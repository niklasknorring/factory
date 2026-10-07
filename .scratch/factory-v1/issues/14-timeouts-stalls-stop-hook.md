# Timeouts, stalls and the Stop-hook phase

Status: ready-for-agent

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
