# Run one issue and watch it live

Status: done (2026-10-07)

Depends on 02. PRD modules 5 and 8, stories 11, 20, 21, 24, 40.

## What

A "Run" button on a pickable card starts one headless Claude Code session in
the target and the UI shows it live.

- **Executor interface**: start(target, prompt) → events, stop(), result.
  Implement `local` only: spawns `claude -p "<loop command>"` with
  `--output-format stream-json --verbose`, cwd = target root, so the
  target's skills, CLAUDE.md, settings and hooks load. A `cloud` executor
  comes later (issues 17–18); nothing above the interface may assume local.
- Verify the CLI flags against the installed `claude --version` before use.
- **Trace store** in SQLite under `dataDir` (SSSF-derived): `runs`, `phases`,
  `events`; cursor reads (`id > ?`). Raw stream saved as JSONL per run.
- Phases recorded for now: `agent`, then `done` or `failed`. Later issues
  add preflight, verify, correct, escalate.
- Session id and cost taken from the stream's result event.
- Run view: phases with durations, streamed tool calls and messages
  (collapsed by default, expandable), elapsed time and running cost.
- Tests use a fake `claude` executable on PATH that replays a recorded
  transcript; no real model calls.

## Acceptance

- With the fake executable: starting a run stores the run, phases and every
  event; the raw JSONL equals what the fake printed; session id and cost are
  stored (test).
- The run view shows events arriving live from the fake (scripted browser
  check with a fake that sleeps between events).
- The executor module has no imports from the UI or the HTTP layer.
- `npm run gate` green.

## Comments

2026-10-07 — Built.

- `src/driver/stream.ts`: stream-json → `AgentEvent` (init, hook, tool_use,
  tool_result, text, thinking, result, other). Shapes from a recorded run of
  claude 2.1.292; trimmed fixture in `test/fixtures/streams/read-title.jsonl`
  (no local paths or hook output).
- `src/driver/executor.ts`: `Executor` interface + `localExecutor(command)`;
  spawns detached (own process group) for 07's stop. Passes `--session-id`
  (assigned up front, so a run is resumable even if it dies early) and
  `--max-budget-usd` from the new optional `loops.<name>.maxBudgetUsd`.
- `src/driver/trace.ts`: SQLite (`node:sqlite`) runs/phases/events + raw JSONL
  per run; cursor reads. `closeInterrupted()` on startup closes runs a dead
  process left open (part of 15; 15 still needs the dirty-tree check).
- `src/driver/runner.ts`: one run per target (in memory), `agent` phase, run
  done only if the result is success AND exit code 0; otherwise failed with
  the reason (result subtype, exit code, stderr tail, or spawn error).
- API: `POST /api/targets/:name/runs` (pickable issues only), `GET
  /api/runs/:id`, `GET /api/runs/:id/events?after=`; `activeRun` on targets;
  `run-changed` on the SSE stream (coalesced 100 ms).
- `src/server/guard.ts`: loopback Host for all /api (DNS rebinding), loopback
  Origin + JSON content type for writes (cross-site POSTs). Tested.
- UI: Run on pickable cards and on the issue page; rail shows the active run;
  run page with status, time, cost (API-equivalent), turns, session, prompt,
  phases, and a timeline pairing each tool call with its result.
- Verified: fake agent with 600 ms between lines → timeline grows live
  (rows at 0.8, 2.1, 2.6, 3.9, 4.4 s), then Finished. **Real Claude** on a
  sandbox target (read-only prompt, maxBudgetUsd 1), started from the UI:
  finished in 8 s, $0.16 API-equivalent, 2 turns, correct answer, tree clean.
- For later issues: user-level hooks and plugins load in headless runs (the
  owner's caveman SessionStart hook was active in the real run). Consider a
  contract option for `--setting-sources project` before issue 16.
  The executor test with a fake doesn't exercise `--max-budget-usd` stopping a
  run; the result subtype for that case is handled generically.
