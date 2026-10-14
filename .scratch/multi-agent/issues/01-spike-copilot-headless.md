# Spike: record Copilot CLI headless runs

Status: done (2026-10-14)

Independent. Needs real Copilot runs (uses the owner's Copilot credits), so
the owner runs or approves it.

## What

In a throwaway git repo with an `AGENTS.md` and one skill, run
`copilot -p … --output-format json` (Copilot CLI 1.0.61+) and keep the
JSONL as fixtures under `test/fixtures/streams/copilot-*.jsonl`. Record:

- the event shapes: start/init, assistant text, tool call and result,
  reasoning, final result; which carry the session id, model, usage;
- `-p` without `--allow-all-tools`, with only `--allow-tool 'shell(git:*)'
  --allow-tool write`: does it run? What does a call that nothing allows
  produce (an event, an error, an exit)?
- `--deny-tool write` / `--excluded-tools`: what the agent sees;
- `--session-id <new uuid>`, then a second `-p` with the same id: is it a
  resume with full context?
- usage: AI credits / premium requests in the output, or nowhere;
- hooks: do repo hooks run in `-p`, do they appear in the stream, does
  `FACTORY_SESSION` reach them?
- how a skill is invoked from `-p` (slash command, skill name in prose);
- exit codes for success, error, SIGTERM; `--max-autopilot-continues`
  relevance in `-p`.

## Acceptance

- Fixtures committed; findings under Comments with the exact commands.
- Each "Unknown until recorded" item in the PRD answered.
- A decision on `--allow-all-tools` (see PRD Decisions), and issues 04–07
  updated with what changed.

## Comments

2026-10-14 — Recorded with Copilot CLI 1.0.61 in a throwaway repo (default model
claude-haiku-4.5, 0.33 premium requests per short run). Fixtures:
`test/fixtures/streams/copilot-{ls,denied,skill,resume}.jsonl` (paths
sanitised to `/work/target`, session id replaced by the fake's).

Commands: `copilot -p "<prompt>" --output-format json --no-ask-user
--no-auto-update --no-remote --session-id <uuid> [--allow-tool …]`.

- **Events**: JSONL `{type, data, id, timestamp, parentId, ephemeral?}`.
  `session.tools_updated` (has `model`) comes before the first turn;
  `assistant.turn_start/turn_end`; `assistant.message` with `content` and
  `toolRequests[{toolCallId, name, arguments}]`; `tool.execution_start`
  (toolName, arguments) and `tool.execution_complete` (`success`, `result
  .content` or `error {message, code}`); `assistant.reasoning`; many
  ephemeral `*_delta` / `background_tasks_changed` lines. The last line is
  `{"type":"result","sessionId","exitCode","usage":{"premiumRequests",
  "sessionDurationMs",…}}`. No final text in it: the reply is the last
  message's `content`.
- **Permissions**: `-p` runs without `--allow-all-tools` (the help text is
  wrong for 1.0.61). A call nothing allows is refused with
  `tool.execution_complete` `success:false, error.code:"denied"`; the run
  goes on and still exits 0. `view`, `grep`, `glob` need no permission.
  A shell redirection (`cat a > b`) was refused even with `shell(cat)`
  allowed and `--deny-tool=write`. `shell(git:*)` allowed
  `cd <dir> && git add … && git commit …`.
- **Resume**: a second `-p` with the same `--session-id` continues the
  session with its context (asked "what did you reply last time" → "DONE").
- **Usage**: `usage.premiumRequests` in the result line; no dollars.
- **Hooks**: a repo hook in `.github/hooks/*.json` (sessionStart/sessionEnd)
  did not run in `-p` mode and nothing about hooks is in the stream or the
  log. So no Stop hook phase for Copilot.
- **Skills**: `/hello banana` invokes the skill `hello` through a `skill`
  tool call; skills load from `.github/skills/` and `.claude/skills/`
  (`session.skills_loaded`, source `project`), plus user and built-in ones.
- **Exit codes**: success 0 with a result line; an unknown `--model` exits 1
  with `Error: …` on stderr and no result line; SIGTERM exits 143, no result.

Decision: `--allow-all-tools` is not needed, so it stays refused. Build 02–08.
