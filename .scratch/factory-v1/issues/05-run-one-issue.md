# Run one issue and watch it live

Status: ready-for-agent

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
