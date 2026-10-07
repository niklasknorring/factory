# Triage chat on the issue page

Status: done (2026-10-07)

Depends on 11. Asked for by the owner (2026-10-07): issues that need triage
stall the factory, and the issue page offers no way to talk them through.

## What

A chat on the issue page with an agent that has the issue as context and can
read the target's code, docs and ADRs. The owner asks questions and makes
comments; the agent asks back (grill-me style) and checks answers against the
code.

The agent never writes. It **proposes**, the factory **disposes**: a reply may
end with a `factory-triage` block holding proposed changes, which the UI shows
as a diff with an **Apply** button. Apply writes and commits through
`editIssue` (only the touched files, backlog prefix). Proposals can be:

- an edit to this issue's body (e.g. a new "Decisions (date)" section, a
  rewritten What or Acceptance),
- a new status (e.g. `ready-for-agent`, `wontfix`),
- new issues (split-offs), written in the target's format next to this one.

Chat settles *questions*; *code* still goes through the issue loop, so the
gate and the verify checks are never bypassed.

## Decisions (2026-10-07)

- The chat can create new issues.
- One session per issue, kept: reopening the issue resumes it
  (`claude -p --resume <session>`).
- No per-session budget limit yet; try it first.

## Shape

- Each message is one headless turn in the target (cwd = target, so its
  CLAUDE.md and skills load), `--session-id` on the first, `--resume` after,
  with read-only tools only (writes in `disallowedTools`), streamed to the page
  over the existing SSE stream.
- One turn at a time per issue; Send is disabled while the agent answers.
- The transcript lives in the trace DB, keyed by target + issue; Apply leaves
  a dated comment in the issue pointing at the chat.
- Apply is refused while a run is active on the target, or when a touched
  file has uncommitted edits (same rules as 11).

## Acceptance

- Parser tests for the `factory-triage` block: issue edits, status, new
  issues; junk or partial blocks are shown as text, never applied.
- Apply tests on a temp repo: one commit, only the touched files; a new issue
  gets the next free number in its feature; the body edit keeps the status
  line and Comments intact.
- A fake-claude test: two messages share one session (`--resume` on the
  second), and the transcript survives a server restart.
- Checked in the browser on a sandbox issue: ask, get a proposal, Apply,
  board updates.
- `npm run gate` green.

## Comments

2026-10-07 — Built.

- Core (pure): `src/core/triage-proposal.ts` (`parseProposal`, `planProposal`,
  `withoutProposal`) and `src/core/line-diff.ts` (`lineDiff`, `foldDiff`;
  import-free, the UI folds the diff).
- Driver: `src/driver/chat-store.ts` (`chat_sessions`, `chat_messages` in the
  trace DB), `src/driver/chat.ts` (`ChatService`: one turn at a time per
  issue, session saved on the first `init` event so a turn that never started
  isn't resumed, issue hash per reply for staleness, re-read hint when the
  issue changed between turns, dirty-file warning, 15 min turn timeout;
  `apply` commits issue + new files, undoes on a failed commit).
- API: `GET/POST /api/targets/:name/chat`, `POST …/chat/stop`,
  `POST …/chat/apply`; SSE `chat-changed`. Apply refused while a run is active
  on the target or the agent is answering.
- UI: `ui/src/Chat.tsx`, beside the issue on wide screens (sticky), under the
  triage form on narrow ones.
- Decisions inside the issue: the agent's `body` covers only the text above
  Comments, and its status line is replaced by the current one (a status
  change only comes from `status`); a proposal is stale once the issue file
  differs from when the turn started; flags are fixed (read-only, project
  settings, `--strict-mcp-config`), not part of the contract.
- Real check on the sandbox: the first proposal copied `needs-triage` from the
  prompt's example, which that contract lacks; the factory refused it. Prompt
  examples now use the target's own statuses. Asked again in the same session
  after a server restart (resume worked, $0.30), the fixed proposal applied as
  one commit with the new issue 02. Turns cost $0.27–0.30.
- Tests: `test/triage-proposal.test.ts`, `test/chat-api.test.ts`.
