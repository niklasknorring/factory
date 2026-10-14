# PRD: Run loops on other coding agents (GitHub Copilot CLI first)

Status: needs-triage
Created: 2026-10-14
Origin: owner request (2026-10-14): "we ALWAYS use claude -p to launch the
agent. Make this work fully on other platforms, such as gh copilot."

## Problem Statement

Every agent the factory starts is Claude Code: `claude -p … --output-format
stream-json`. The whole driver assumes it:

- `src/driver/executor.ts` builds Claude's argv (`-p`, `--output-format
  stream-json --verbose`, `--session-id` / `--resume`).
- `src/driver/stream.ts` parses Claude's stream-json events (init, hooks,
  tool_use, result with `total_cost_usd` and `permission_denials`).
- `src/core/contract.ts` (`agentFlags`) and the loop fields are Claude flags:
  `permissionMode`, `allowedTools` / `disallowedTools` in Claude's pattern
  syntax (`Bash(npm run *)`), `settingSources`, `maxBudgetUsd`.
- `src/driver/chat.ts` (`CHAT_FLAGS`) makes the triage and intake chats
  read-only with Claude flags (`--disallowedTools Edit …`,
  `--strict-mcp-config`).
- `src/core/tool-pattern.ts` suggests Claude permission patterns for denied
  calls and knows which commands Claude lets through on its own.
- Cost is US dollars from Claude's result event: run history, drain
  `maxCostUsd`, the run page's "API-equivalent" figure.
- Loop commands are Claude slash commands (`/issue-loop {path}`).
- Only `FACTORY_CLAUDE` swaps the binary, and only for the fake.

So a target can't run its loop on GitHub Copilot (or Codex, or another
agent), even when its owner has Copilot and not Claude, or wants to compare.

## Solution

An **agent adapter** seam: everything agent-specific moves behind one
interface, with Claude Code as the first adapter (no behaviour change) and
GitHub Copilot CLI as the second. The driver, verification, gates, drain,
triage and UI speak only the factory's own event and usage types.

Per adapter:

- **Launch**: argv for a new session, a resumed session (corrections, chat
  turns), loop options (model, effort, permissions, budget).
- **Events**: one output line → the factory's `AgentEvent`s.
- **Usage**: what a run used, in the unit the agent reports (USD, AI credits,
  premium requests, or unknown).
- **Permissions**: the loop's allow/deny vocabulary, validation of patterns,
  suggestions for denied calls, and the read-only set for chats.
- **Capabilities**: which factory features it supports (stream of tool calls,
  hook events, budget cap, denials list, image attachments), so the UI shows
  what is real and hides what isn't.

The **choice of agent is per loop** in the target's `factory.config.json`
(`"agent": "copilot"`, default `"claude"`), because the loop command and
permissions depend on it. **Where the binary is** is machine config in
`factory.json` (`agents.copilot.command`), replacing `FACTORY_CLAUDE`.

### What Copilot CLI offers (1.0.61, from `copilot --help`)

- `-p <prompt>` non-interactive, `--output-format json` (JSONL),
  `--stream on`.
- `--session-id <uuid>`: sets the UUID of a new session, or resumes an
  existing one; `--resume[=id]` too. Corrections and chats map onto this.
- `--allow-tool` / `--deny-tool` with patterns like `shell(npm run:*)`,
  `write`, `url(…)`, `<mcp-server>(tool)`; deny beats allow.
  `--available-tools` / `--excluded-tools` hide tools from the model.
  `--allow-all-tools` is documented as "required for non-interactive mode".
- `--model`, `--effort` (none…max), `--no-ask-user`, `--no-auto-update`,
  `--no-remote`, `--disable-builtin-mcps`, `--attachment <image>`,
  `--secret-env-vars`.
- Reads `AGENTS.md` and skills; usage is AI credits / premium requests, not
  dollars.

Unknown until recorded (issue 01): the JSONL event shapes, whether a refused
tool call ends the run or is reported, whether `-p` works without
`--allow-all-tools`, how usage appears in the output, whether hooks fire and
are visible, how a skill is invoked from `-p`, and exit codes.

## Decisions

- Claude Code stays the default; existing contracts work unchanged.
- "Code disposes" does not change: verification and gates are
  agent-independent.
- `--allow-all-tools` / `--yolo` / `--allow-all` are refused in contracts,
  like Claude's `bypassPermissions`, **unless issue 01 shows `-p` cannot run
  without it**. Then the owner decides (comment on 01) before 04 starts.
- Usage is stored with its unit. Drain and loop limits name their unit
  (`maxCostUsd` stays Claude-only; Copilot limits by issues and minutes, plus
  credits if 01 shows they are reported).

## Open questions (for triage)

- Pick the agent per run from the UI (a toggle next to Run), or only per loop
  in the contract? Proposal: contract only for now; a target that wants both
  defines two loops.
- One `allowedTools` list with per-agent syntax, or per-agent keys
  (`copilot.allowTools`)? Proposal: the existing fields, validated with the
  loop's agent's syntax.

## Issues

| # | Issue | Depends on |
|---|-------|------------|
| 01 | Spike: record Copilot CLI headless runs | none |
| 02 | Agent adapter seam (Claude only) | none |
| 03 | `agent` per loop, binaries in factory.json | 02 |
| 04 | Copilot adapter: run one issue | 01, 03 |
| 05 | Usage with units, limits per unit | 04 |
| 06 | Denied calls and "allow" for Copilot | 04 |
| 07 | Triage and intake chat on Copilot | 04 |
| 08 | Agent shown in the UI, preflight, docs | 04 |
| 09 | First real Copilot run | 05, 06, 07, 08 |

## Out of Scope

- Copilot's cloud coding agent (assign an issue on GitHub, get a PR): that
  is the cloud-executor question (v1 17/18).
- Agent SDKs or ACP (`copilot --acp`) instead of the CLI; revisit if the CLI's
  JSON output is too thin.
- Running the factory on Windows (process groups are POSIX).
- Targets' loop skills: each target makes its own loop work for Copilot.

## Comments

2026-10-14 — 01–08 done; 09 (first real run) is with the owner. Open
questions decided while building:

- Agent per loop in the contract only (no UI toggle); `chatAgent` for chats.
- The existing `allowedTools` / `disallowedTools` fields, in the loop's
  agent's syntax, checked by that agent.
- `--allow-all-tools` is not needed for `-p` (01), so it stays refused.
