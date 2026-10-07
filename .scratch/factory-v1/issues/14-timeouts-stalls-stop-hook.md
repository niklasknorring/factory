# Timeouts, stalls and the Stop-hook phase

Status: done (2026-10-07)

Depends on 05. Stories 23, 43, 45.

## What

- After the agent's final result event, until the process exits, the run is
  in a `stop-hook` phase (targets may run long Stop hooks, e.g. up to an hour).
- A run is killed at the contract's `timeoutSeconds`; outcome `timed-out`,
  cleanup as in 07 when present.
- No event for a configurable silence → the run is flagged "possibly
  stalled" (e.g. waiting on a permission prompt) in the UI, not killed.

## Acceptance

- Tests with fake agents: a long tail after the result shows the stop-hook
  phase; exceeding the timeout kills and records `timed-out`; silence flags
  a stall and clears when events resume.
- `npm run gate` green.

## Comments

2026-10-07 — Built.

- Stop hook: the agent phase ends at the final result; a `stop-hook` phase
  runs until the process exits and holds the hook's events. A non-zero exit
  after a good result fails the stop-hook phase (and the run).
- Timeout: `timeoutSeconds` caps the whole run from agent start; when it
  fires the run is stopped like a manual stop (stash, commits kept), status
  `timed-out`. Also checked after verify, since it can land while the gate
  command runs (the gate has its own timeout and is not killed early).
- Stall: new `loops.<name>.stallSeconds` (default 600). Flagged, never
  killed, only while the agent is working (not during the Stop hook or
  checks); cleared when output resumes. Checked at least twice per window,
  at most every 5 s. `GET /api/runs/:id` returns `live: { lastOutputAt,
  stalled, stallSeconds }` from the runner.
- Permission denials: captured a real one (claude 2.1.292, `-p`, Bash
  `touch`): `permission_denials: [{ tool_name, tool_use_id, tool_input }]`;
  in headless mode a denial fails the call at once, it does not hang. Parsed
  into the result event; the run page lists each denied call once with a
  hint to allow it in the target's `.claude/settings.json`.
- UI: phase names (Stop hook, Checks, Correction…), "Timed out", stall
  banner, Stop-hook hint. Browser-checked by replaying the real denial
  transcript with delays and a 5 s fake Stop hook.
