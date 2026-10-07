# Drain the queue

Status: ready-for-agent

Depends on 09. Stories 12–14.

## What

- "Drain" runs pickable issues one after another until none are left.
- Limits set at start: max issues, max total cost, max wall time.
- "Pause after this issue" finishes the current run, then stops.
- "Stop on escalation" on by default.
- The UI shows drain progress: done / escalated / remaining, cost so far.

## Acceptance

- Tests with a fake agent and fixture backlog: drains in pick order; each
  limit stops it; pause stops after the current run; escalation stops it when
  the setting is on and continues when off.
- `npm run gate` green.
