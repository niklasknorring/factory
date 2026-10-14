# Spike: record Copilot CLI headless runs

Status: ready-for-human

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
