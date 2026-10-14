# Agent adapter seam (Claude only, no behaviour change)

Status: done (2026-10-14)

Independent.

## What

Move everything Claude-specific behind an `AgentAdapter` interface, with
`claudeAdapter` as its only implementation:

- argv for start, resume and loop options (from `executor.ts` and
  `agentFlags` in `contract.ts`);
- line parsing (`stream.ts` → `claude/stream.ts`); `AgentEvent` stays the
  factory's own type;
- the chat's read-only flags (`CHAT_FLAGS`);
- denied-call pattern suggestions (`tool-pattern.ts`), keeping the UI's
  import-free rule (`test/ui-imports.test.ts`);
- a `capabilities` record (budget cap, hook events, denials, image input).

`localExecutor` takes an adapter and a command; it keeps process groups,
stop and stderr capture, which are agent-independent.

## Acceptance

- `npm run gate` green with no test changed except imports/paths.
- `grep -rn "claude\|stream-json\|--allowedTools" src` hits only the Claude
  adapter (and the default adapter name).
- A fake second adapter in a test runs an issue end to end through the
  runner with its own argv and line format.

## Comments

2026-10-14 — Built. `src/agents/`: `types.ts` (`AgentAdapter`: args,
loopFlags, chatFlags, checkLoop, parser, usageUnit, capabilities),
`events.ts` (the factory's `AgentEvent`), `claude.ts` (the old stream.ts
parser plus the flags from contract.ts and chat.ts), `registry.ts`.
`localExecutor` takes per-agent commands and builds argv through the adapter;
runner and chat parse with a fresh `adapter.parser()` per process.
Acceptance, as met: the "fake second adapter" is the real Copilot adapter
driven end to end against the fake CLI (`test/copilot-run.test.ts`).
`stream-json` and `--allowedTools` now appear only in `src/agents/`; the
word "claude" also remains as the default agent name (registry, trace and
chat store defaults for older rows) and in comments.
