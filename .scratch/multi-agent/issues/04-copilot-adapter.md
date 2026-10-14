# Copilot adapter: run one issue

Status: done (2026-10-14)

Depends on 01, 03. Triage after 01: the details below are guesses until
the spike's findings are in.

## What

`copilotAdapter` for Copilot CLI:

- argv: `-p <prompt> --output-format json --session-id <uuid>` (same id to
  resume a correction), `--no-ask-user --no-auto-update --no-remote`,
  `--model`, `--effort`, `--allow-tool` / `--deny-tool` per pattern.
- parser for the JSONL recorded in 01 → `AgentEvent`s (init, text, tool_use,
  tool_result, thinking, result).
- capabilities from 01 (no USD budget; hooks and denials as found).
- `test/fixtures/fake-copilot.mjs` (or `fake-claude.mjs` with a format flag)
  replaying the 01 fixtures.

## Acceptance

- A loop with `"agent": "copilot"` runs an issue against the fake: preflight
  → agent → verify → done, and a failing gate → correction in the same
  session → escalate. Same runner tests as Claude, parameterised by adapter.
- `--allow-all-tools` / `--yolo` / `--allow-all` refused in a contract,
  unless 01 decided otherwise.

## Comments

2026-10-14 — Built: `src/agents/copilot.ts`. Uses `--allow-tool=X` /
`--deny-tool=X` (`=` form: the options are variadic). Claude-only fields
(`maxBudgetUsd`, `permissionMode`, `settingSources`) and Claude-style
patterns are contract errors in a Copilot loop. Tests:
`test/copilot-agent.test.ts` (parser on the 01 fixtures, args, flags, contract
errors), `test/copilot-run.test.ts` (run → done; failing gate → correction in
the same session, usage summed). Browser-checked a fake Copilot run page.
