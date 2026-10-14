# Copilot adapter: run one issue

Status: needs-triage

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
