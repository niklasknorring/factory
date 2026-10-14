# Agent adapter seam (Claude only, no behaviour change)

Status: ready-for-agent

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
