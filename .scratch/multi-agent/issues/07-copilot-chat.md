# Triage and intake chat on Copilot

Status: done (2026-10-14)

Depends on 04.

## What

The triage and intake chats run on the target's chosen agent (the `issue`
loop's agent, or a contract-level `chatAgent`; decide in triage).

- Read-only on Copilot: `--deny-tool write`, writes excluded via
  `--excluded-tools`, `--disable-builtin-mcps`, web fetch/search allowed if
  01 shows a way, `--no-ask-user`. Shell redirections can still write; the
  existing changed-files check after a turn reports them.
- Each issue keeps one session (`--session-id` resume), across restarts.
- Pasted screenshots go as `--attachment` files.
- The `factory-triage` / `factory-intake` blocks parse the same.

## Acceptance

- Chat tests run against the Copilot fake: first turn, resumed turn, image
  turn, a turn that wrote a file is flagged.

## Comments

2026-10-14 — Built with `chatAgent` (contract, default the issue loop's
agent). Copilot chat flags: `--deny-tool=write`, `--excluded-tools=create`
and `edit`, `--allow-tool=shell(git log)` and other read-only commands,
`--allow-all-urls` (as Claude's chat allows WebFetch), `--disable-builtin-mcps`
(user-level MCP servers from ~/.copilot still load: Copilot has no flag to
turn all of them off). Images are attached with `--attachment` and named in
the prompt. Sessions remember their agent; a changed `chatAgent` starts a new
session with the first prompt.
