# PRD: Factory — a local control panel for agent issue loops

Status: ready-for-agent
Created: 2026-10-07
Origin: design conversation in the `riddarhuset2` repo (first target). This
document is self-contained; a session in this repo has no access to that
conversation.

## Problem Statement

I run coding-agent loops over a markdown issue backlog in my product repos.
Today that means prompting Claude Code by hand: "run the issue loop", "now
this issue", "what's left?", "why did it stop?". The loop itself works — it
picks an issue, writes a failing test for the acceptance, implements, gates,
reviews, commits and marks the issue done, or escalates — but:

- **The agent judges itself.** The same agent that does the work decides the
  work is done. Gates run, but nothing outside the agent checks that the gate
  actually passed, that a commit exists, or that the issue file says `done`.
- **No overview.** To see the backlog, what is ready, what is blocked, what
  finished, what escalated and why, I grep markdown files.
- **No control without prompting.** Starting, pausing, stopping, answering an
  escalation's question, re-queueing an issue: all of it is typing into a chat.
- **No run history.** How long a run took, what it cost, how many retries,
  which tool calls it made — gone when the terminal scrolls.

## Solution

A separate local project — the **factory** — with two parts:

1. A **driver** that owns the loop in code: it picks the next issue, starts a
   headless Claude Code session in the target repo, independently verifies the
   result, retries once with a correction prompt in the same session, and
   otherwise escalates. "Agent proposes, code disposes."
2. A **web UI** on localhost to control the driver and see progress: a
   backlog board, a live view of the current run, an escalation inbox, and a
   run history with duration and cost.

The factory knows nothing about any target's domain. Each target repo
describes itself with one small config file (the **target contract**). The
target keeps its own procedures (Claude Code skills), backlog, gates and
hooks; the factory only drives and verifies.

## Background and context

### The first target: riddarhuset2

- Next.js 16 / React 19 / Prisma 7 / Postgres app, TypeScript, at
  `~/work/riddarhuset2`. Work is committed directly on `main` (no feature
  branches) — a deliberate choice by the owner.
- **Backlog**: `.scratch/<feature>/issues/NN-slug.md`, one file per issue,
  PRD at `.scratch/<feature>/PRD.md`. Each issue has a `Status:` line near the
  top. Statuses: `needs-triage`, `needs-info`, `ready-for-agent`,
  `ready-for-human`, `wontfix`, `done (YYYY-MM-DD)` (note the date suffix).
  Issues may say `Depends on NN` (same feature directory) or `Independent.`
  Conversation goes under a `## Comments` heading at the bottom. Most issues
  have an `## Acceptance` section. As of 2026-10-07: 33 issues — 8
  ready-for-agent, 8 ready-for-human, 6 needs-triage, 1 wontfix, 3 done.
- **The issue loop** is a Claude Code skill (`.claude/skills/issue-loop/`),
  invoked as `/issue-loop <issue path>`. Steps: pick → read and decide
  readiness → pin acceptance in a failing test → implement → gate
  (`npm run gate:app`, plus `-- --build` when routes change) → `/code-review`
  → record (set `Status: done (date)`, append a comment, commit on main,
  append to `.scratch/issue-loop/log.md`) or escalate (revert/stash, set
  `needs-info` / `needs-human`, write the question under Comments, log
  `escalated`). Rule: a second red gate on the same cause is an escalation.
  It can run headless: `claude -p "/issue-loop <path>"`.
- **Log line format** in `.scratch/issue-loop/log.md`:
  `YYYY-MM-DD | <issue path> | done/escalated | <commit sha> | <note>`.
- **A second loop**, `/parser-loop`, improves a PDF parser over a corpus. It
  is long-running and shaped differently (measure → pick defect cluster →
  fix → gate). Supported later, not in the first version.
- **Stop hook**: every Claude Code session in that repo ends with a
  `corpus:sync` Stop hook that may run up to 3600 s (re-ingesting data).
  Headless runs trigger it too.
- **Shared resources**: `.next/` is shared between `npm run dev` and
  `npm run build`; the loop itself starts a dev server for on-screen checks.
  One local Postgres dev database (no real users).
- Claude Code CLI version at time of writing: 2.1.292. Verify headless flags
  (`-p`, `--output-format stream-json`, `--verbose`, `--resume`,
  `--permission-mode`, `--allowedTools`) against the installed version before
  relying on them.

### Prior art: Super Simple Software Factory (SSSF)

<https://github.com/disler/super-simple-software-factory>, MIT. Evaluated and
**not used as a base**: it drives the `pi` agent with OpenRouter/OpenAI keys
(so Claude Code skills, CLAUDE.md and hooks would not load), installs itself
into the target repo's root, has a read-only UI, and has no backlog concept.
We **borrow these designs** (credit them as SSSF-derived in code comments):

- **Three phase kinds**: engineer (human), agent, code — each run is a
  sequence of named phases with the same tracing wrapper.
- **Envelope + gates**: the agent ends with a typed JSON result (envelope);
  code verifies the claims afterwards (`artifacts_exist`,
  `diff_matches_claims`, `tests_pass`).
- **Correction in-session**: a failed gate resumes the same agent session
  with a correction prompt instead of starting cold.
- **SQLite trace**: every event is written to SQLite as it happens; readers
  poll with a cursor (`WHERE id > ?`); live view and history use the same
  query. Raw stream files are the permanent record, the DB is the index.
- **Waterfall view** of phases and tool calls per run.

Read SSSF's gates module, trace schema and phase context managers before
designing the equivalents here.

## User Stories

Backlog and overview

1. As the owner, I want to register a target repo by path, so that the factory can drive loops there.
2. As the owner, I want the factory to validate a target's contract at startup and show exactly what is wrong, so that format drift fails loudly instead of silently picking nothing.
3. As the owner, I want a board of all issues grouped by feature and by status, so that I see the whole backlog without grepping.
4. As the owner, I want each issue card to show its title, status, dependencies and whether it is pickable now, so that I know what the agent will take next.
5. As the owner, I want blocked issues to show which dependency blocks them, so that I can unblock them.
6. As the owner, I want a "my queue" view of `ready-for-human` and `needs-triage` issues, so that my own work sits next to the agent's.
7. As the owner, I want to open an issue and read its full markdown, including Comments, so that I don't need the editor for that.
8. As the owner, I want the board to refresh when issue files change on disk, so that edits made in my editor or by the agent appear without reload.
9. As the owner, I want counts per status and per feature, so that I see progress at a glance.
10. As the owner, I want to see the next N issues in pick order, so that I can predict a drain run.

Controlling runs

11. As the owner, I want to start a run on one specific issue, so that I can direct the agent without typing a prompt.
12. As the owner, I want to start "drain mode" that runs pickable issues one after another until none remain, so that I can walk away.
13. As the owner, I want to set a limit for drain mode (max issues, max total cost, max wall time), so that a drain cannot run away.
14. As the owner, I want to pause drain mode after the current issue, so that I can stop cleanly.
15. As the owner, I want to stop the current run immediately, so that I can abort a run that is going wrong.
16. As the owner, I want a stopped run to leave the target's working tree clean, with any partial work stashed under a named stash, so that I can resume my own work on main.
17. As the owner, I want the factory to refuse to start when the target's working tree is dirty, and tell me which files, so that it never mixes its changes with mine.
18. As the owner, I want only one run per target at a time, enforced by the factory, so that two runs never fight over the same working tree.
19. As the owner, I want to re-queue an escalated issue after answering it, so that the agent retries with my answer.

Live run view

20. As the owner, I want to see the current run's phases (preflight, agent, verify, correct, record/escalate) with status and duration, so that I know where it is.
21. As the owner, I want to see the agent's tool calls and messages stream in live, so that I can watch what it is doing.
22. As the owner, I want to see gate command output when verification runs, so that I see why a gate failed.
23. As the owner, I want to see when the target's long Stop hook is running, as its own phase, so that a long tail doesn't look like a hang.
24. As the owner, I want running cost and elapsed time for the current run, so that I can judge whether to stop it.

Verification (code disposes)

25. As the owner, I want the driver to run the target's gate command itself after the agent finishes, so that "gate passed" is a fact, not a claim.
26. As the owner, I want the driver to check that a new commit exists on the target branch since the run started, so that "committed" is a fact.
27. As the owner, I want the driver to check that the issue file's status became done, so that the backlog stays truthful.
28. As the owner, I want the driver to compare the agent's result envelope (files changed, checks run) with the actual diff, so that the agent's summary can be trusted.
29. As the owner, I want a failed verification to resume the same agent session once with a correction prompt naming the failed check, so that small misses get fixed without a cold start.
30. As the owner, I want a second failed verification to escalate the issue instead of retrying, so that the loop never spins.
31. As the owner, I want an agent-declared escalation to be verified too (status set to needs-info/needs-human, question written, tree clean), so that escalations are complete.

Escalation inbox

32. As the owner, I want an inbox listing escalated issues with the agent's question, so that I can see what needs me.
33. As the owner, I want to answer an escalation in a form, so that my answer is appended under the issue's Comments with a date.
34. As the owner, I want answering to optionally set the issue back to ready-for-agent, so that it re-enters the queue.
35. As the owner, I want backlog edits made by the factory to be committed as a separate, clearly labelled commit in the target, so that the working tree stays clean for the next preflight.

Triage

36. As the owner, I want to change an issue's status from the UI, so that triage doesn't require the editor.
37. As the owner, I want status changes to keep the file's existing format (including the `done (date)` style), so that the target's own skills still parse it.

History

38. As the owner, I want a list of past runs with issue, outcome, duration, cost, retries and commit, so that I can review what the factory did.
39. As the owner, I want to open a past run and see the same phase/tool-call view as live, so that I can investigate after the fact.
40. As the owner, I want the raw agent stream of each run kept on disk, so that nothing is lost if the index changes.
41. As the owner, I want per-issue history (all runs of that issue), so that I see repeated failures.

Safety and operations

42. As the owner, I want the UI and API to listen on 127.0.0.1 only, so that nobody else on the network can start agents on my machine.
43. As the owner, I want a run to time out after a configured maximum (longer than the target's Stop hook), so that a hung session is killed.
44. As the owner, I want the factory to survive a restart: an interrupted run is marked interrupted, and the target is checked for a dirty tree on startup, so that crashes don't leave invisible state.
45. As the owner, I want headless runs to use the target's own permission settings, and a run that stalls on a permission prompt to be detected and reported, so that unattended runs don't hang silently.

Later (designed for, not built in v1)

46. As the owner, I want a second loop type (the parser loop) selectable per run, so that the factory drives both loops.
47. As the owner, I want a second target repo (e.g. `~/work/fun/padelclub`), so that the contract is proven general.
48. As the owner, I want optional per-run git worktrees, so that I can keep working on main while the factory runs.
49. As the owner, I want scheduled drains (e.g. nightly), so that the backlog moves while I sleep.

## Implementation Decisions

### Shape

- Separate repository, **local only**. Never deployed. One Node process serves
  the HTTP API and the built UI and runs the driver.
- **Language: TypeScript on Node 22+** (matches the owner's targets; one
  toolchain). UI: Vite + React. Live updates to the browser via
  Server-Sent Events backed by the SQLite cursor pattern.
- **SQLite** (Node's built-in `node:sqlite` or `better-sqlite3`) for the run
  index; raw agent streams as JSONL files per run under a factory-owned data
  directory.
- The factory's own configuration lists targets by name and absolute path.

### Modules (deep modules first — these carry the tests)

1. **Target contract** — loads and validates a target's config file; fails
   with a precise error list. Interface: `loadTarget(path) → Target | errors`.
2. **Backlog reader** — parses issue files into
   `{ path, feature, number, title, status, statusDate?, dependsOn[],
   independent, hasAcceptance, comments[] }` using the contract's patterns.
   Computes pickability and pick order (target's rule: all dependencies done;
   prefer `Independent.`, then lowest number; never pick needs-info,
   needs-human, ready-for-human, wontfix). Pure; no I/O beyond reading files.
3. **Backlog writer** — sets a status and appends a dated comment while
   preserving the rest of the file byte-for-byte. Pure transform on file
   text + a thin write.
4. **Run state machine** — the driver's phases and transitions, pure:
   `preflight → agent → verify → (correct → verify)? → record | escalate`,
   plus `aborted`, `interrupted`, `timed-out`. Given events, returns the next
   action. No process or git calls inside.
5. **Agent runner** — spawns `claude -p` in the target directory with
   `--output-format stream-json`, streams events into the trace, supports
   resume by session id for the correction prompt, kill on stop/timeout,
   extracts cost and session id from the result event.
6. **Verifier** — the gates (SSSF-derived): `gate_passes` (runs the
   contract's gate command), `commit_exists` (HEAD moved since run start),
   `status_is(done|escalated-set)`, `tree_clean`, `envelope_matches_diff`.
   Each returns `{ name, passed, detail }`.
7. **Git guard** — preflight dirty check, named stash on abort
   (`factory/<run-id>`), HEAD capture, committing factory-made backlog edits.
8. **Trace store** — SQLite schema (SSSF-derived): `runs`, `phases`,
   `events`, `gate_results`; cursor reads for live and history.
9. **HTTP API + SSE** and **UI**.

### Target contract (v1)

A file at the target's root, e.g. `factory.config.json`. Shape (decision,
field names may be refined while building module 1):

```json
{
  "backlog": ".scratch/*/issues/*.md",
  "status": {
    "pattern": "^Status: ([a-z-]+)(?: \\((\\d{4}-\\d{2}-\\d{2})\\))?",
    "pickable": ["ready-for-agent"],
    "done": "done",
    "escalated": ["needs-info", "needs-human"],
    "human": ["ready-for-human", "needs-triage"],
    "neverPick": ["needs-info", "needs-human", "ready-for-human", "wontfix", "needs-triage"]
  },
  "dependsOn": "^Depends on ([0-9, ]+)",
  "independent": "\\bIndependent\\.",
  "comments": "## Comments",
  "acceptance": "## Acceptance",
  "loops": {
    "issue": {
      "command": "/issue-loop {path}",
      "gate": "npm run gate:app",
      "timeoutSeconds": 7200
    }
  },
  "branch": "main",
  "backlogCommitPrefix": "chore(backlog):"
}
```

### Result envelope

The target's loop skill ends its final message with a fenced block tagged
`factory-result`:

```json
{
  "issue": ".scratch/<feature>/issues/NN-slug.md",
  "outcome": "done | escalated",
  "commit": "<sha or null>",
  "filesChanged": ["..."],
  "checks": [{ "command": "npm run test:x", "passed": true }],
  "question": "<escalation question or null>"
}
```

The driver parses it from the stream's final result. Missing or malformed
envelope = failed verification (one correction allowed). This requires a
small change to the target's loop skill — tracked in the target repo, not
here.

### Run semantics

- **Preflight** (code): contract valid, tree clean, on the contract branch,
  no other run active for the target, issue still pickable. Records HEAD.
- **Agent** (agent): `claude -p "<loop command>"` with cwd = target root, so
  the target's skills, CLAUDE.md, settings and hooks load. Permissions come
  from the target's `.claude/settings.json`; the factory does not widen them.
  Silence beyond a threshold with no result event is reported as a possible
  stall.
- **Stop hook**: shown as a phase from the moment the agent's final result
  event arrives until the process exits.
- **Verify** (code): run all gates. All pass → record. Any fail and no
  correction used → **correct**: resume the session with a prompt that lists
  each failed gate's name and detail. Fail after correction → escalate.
- **Escalate** (code, if the agent didn't): stash any changes under
  `factory/<run-id>`, set the issue to `needs-info`, append the failed gates
  as a comment, commit that backlog edit with the backlog prefix.
- **Record** (code): the target's skill already logs and commits; the driver
  only stores the run. The factory never writes into the target's own loop
  log.
- **Drain**: repeat with the next pickable issue until none, a limit is hit,
  pause is requested, or an escalation occurs when "stop on escalation" is on
  (default on).
- One run per target, serial. Worktrees are later (story 48).

### Security

Bind to 127.0.0.1. No auth in v1 because of that; refuse to start if the
configured host is anything else.

## Testing Decisions

- Test external behaviour through module interfaces, not internals. A good
  test feeds real-shaped input (issue markdown, a recorded stream-json
  transcript, a git repo in a temp dir) and asserts on output.
- **Backlog reader/writer**: fixture issue files copied from the first
  target's real formats (including `done (date)`, `Depends on`,
  `Independent.`, missing Acceptance, existing Comments). Writer round-trip:
  untouched parts byte-identical.
- **Contract loader**: valid config, each kind of invalid config, and a
  backlog where the pattern matches nothing (must error, not return empty).
- **Run state machine**: table-driven — event sequence in, phase sequence
  and final outcome out; covers correction once, escalation on second
  failure, abort, timeout, interrupted.
- **Verifier and git guard**: against a throwaway git repo in a temp dir
  with a fake gate command (`exit 0` / `exit 1`).
- **Agent runner**: against recorded stream-json transcripts and a fake
  `claude` executable on PATH; no real model calls in tests.
- One manual end-to-end check against the real first target with a trivial
  issue before calling v1 done.

## Out of Scope (v1)

- Parser loop, second targets, worktrees, parallel runs, schedules (designed
  for, built later).
- Writing PRDs from the UI (grilling and PRD writing stay conversational in
  Claude Code). Issues can be written from the UI since 2026-10-08: an intake
  chat and a quick form (issue 21).
- Any agent other than Claude Code; any model provider config.
- Deploying the factory anywhere; multi-user; auth.
- Editing code or diffs from the UI.
- Replacing the target's skills or prompts — the factory never holds a copy
  of a procedure.

## Further Notes

### Delivery order

1. Contract + backlog reader + read-only board (useful on day one, no risk).
2. Trace store + agent runner + one manual run on a chosen issue, live view.
3. Verifier + state machine + correction/escalation + history.
4. Inbox, triage edits, drain mode with limits.
5. Later stories.

### Open questions

- **Billing**: `claude -p` uses the owner's Claude Code login. Confirm that
  headless volume fits the plan before drain mode; the Agent SDK (API key)
  is the alternative.
- **Permissions**: will the first target need an allowlist
  (`/fewer-permission-prompts`) before unattended runs stop stalling?
- **Stop hook**: should the factory skip waiting on it when the run touched
  no corpus files, or should the target's hook decide that itself
  (preferred — keeps domain knowledge in the target)?

### Changes needed in the target repo (riddarhuset2), tracked there

- Add `factory.config.json`.
- Make `/issue-loop` end with the `factory-result` envelope.
- Optional: permission allowlist for headless runs.

### Continuing in this repo

Start a fresh Claude Code session here, point it at this file, and run
`/to-issues` (or write issues by hand) following the delivery order. The
first target lives at `~/work/riddarhuset2`; read its
`.claude/skills/issue-loop/SKILL.md` and a few `.scratch/*/issues/*.md`
files before building the backlog reader.
