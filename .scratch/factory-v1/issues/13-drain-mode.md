# Drain the queue

Status: done (2026-10-12)

Depends on 09. Stories 12–14.

## What

- "Drain" runs pickable issues one after another until none are left,
  optionally only those of one feature folder (an epic).
- Limits set at start: max issues, max total cost, max wall time.
- "Pause after this issue" finishes the current run, then stops.
- "Stop on escalation" on by default.
- The UI shows drain progress: done / escalated / remaining, cost so far.

## Acceptance

- Tests with a fake agent and fixture backlog: drains in pick order; each
  limit stops it; pause stops after the current run; escalation stops it when
  the setting is on and continues when off.
- `npm run gate` green.

## Comments

2026-10-12 — Built, with a feature scope added: the use case was draining one
epic (tree-cms `female-lineage` 01–05) without babysitting.

- `src/core/drain.ts`: `nextDrainStep` (pure, table-tested). Anything but
  `done` stops it; `escalated` only when stopOnEscalation is on. An issue is
  never picked twice in one drain. Limits are checked between issues.
- `src/driver/drain.ts`: `Drainer` re-reads contract + backlog before every
  pick and runs through the existing Runner. In memory, one per target.
- API `POST /api/targets/:name/drain`, `POST …/drain/pause`; `drain` on the
  target view; new `drain-changed` event. Single runs and other writes are
  refused while draining.
- UI: "Run one after another" on the Board (scope, limits, escalation box,
  pause, last result with links to its runs).
- Tests: `test/drain.test.ts` with the acting fake (now reads the issue from
  the prompt, `FAKE_ACT_BY_ISSUE` per issue) and real verification.
- Browser-checked on a sandbox: gamma 01, 02 done, 03 escalated → stopped.
