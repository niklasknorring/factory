---
name: issue-loop
description: Run one iteration of the issue loop — pick a ready-for-agent issue from .scratch/*/issues/, pin its acceptance in a failing check, implement, gate with {{gate}}, review, commit, mark done. Use when asked to work the backlog, implement an issue, run the issue loop, or pass a .scratch issue path.
---

# Issue loop

This skill takes one issue from start to finish with no human involved. Issues
live in `.scratch/<feature>/issues/NN-slug.md` (`docs/agents/issue-tracker.md`).
The product brief of a feature is `.scratch/<feature>/PRD.md`; project rules are
in `CLAUDE.md`. This file is the procedure. If the argument is a path, work that
issue. Otherwise, pick one.

**The goal is the issue's acceptance.** "The code looks done" doesn't count,
and neither does "the user will check it". Each acceptance line needs a check
that passes. Otherwise, the issue isn't done.

## Context budget

Every turn re-reads the whole conversation, so a run costs roughly turns ×
context. Keep both small:

- **Batch.** Put independent reads and checks in one Bash call
  (`a && b && c`), not one call each.
- **Read slices.** `grep -n` first, then read a line range. Don't dump large
  files; query them with a short script and print a summary.
- **Trim output.** Pipe the gate through `| tail -30`.
- **Delegate broad searches** to an `Explore` subagent and keep only its
  conclusion.
- **Stay on budget.** Past about 60 tool calls with the acceptance still out
  of reach, the issue is too big: escalate with a proposed split (§8).

## 1. Pick

If you were given a path, skip this step. Otherwise:

```
grep -l "^Status: ready-for-agent" .scratch/*/issues/*.md
```

Take the first issue whose `Depends on NN` issues (same feature directory) all
say `Status: done`. Prefer `Independent.` issues, then the lowest number. Never
pick `needs-info`, `needs-human`, `ready-for-human`, `needs-triage`, `blocked`
or `wontfix`.

## 2. Read, then decide whether it is ready

Read the issue, its feature's PRD, `CLAUDE.md`, and the code the issue names.
It is ready only if you can write down, before touching code:

- **acceptance**: observable results (a function returns Y, a command prints X,
  a page shows Z);
- **where**: the files or modules the change goes in;
- **how you will verify it**: which check proves each acceptance line.

No `## Acceptance`? Derive one from `## What` and **write it into the issue
file** first. If that needs a product decision that isn't written down,
escalate (§8). Don't guess it.

## 3. Pin the acceptance before the change

Write the check first and watch it fail for the reason you expect (`tdd`
skill). A check that was already green before the change doesn't pin anything.
Put decisions in small modules with tests next to them; keep glue code thin.
{{testHint}}

## 4. Implement

- Reuse before you write. Grep for the helper first.
- Match the surrounding code: naming, comment density, idiom.
- Stay inside the issue. Note anything else you spot as a follow-up under the
  issue's `## Comments`, not in this diff.
- Don't deploy, don't call paid or remote services, don't read secrets files.
  Rules specific to this project are in `CLAUDE.md`; they win over this file.

## 5. Gate

```
{{gate}}
```

Red gate: fix and run again. **A second red gate on the same cause means
escalate (§8).** Don't make a third attempt. Run the full gate when the change
is done and again after review fixes; in between run narrow checks.

## 6. Review

Run `/code-review` on the diff if that skill exists; otherwise re-read your own
diff against the acceptance. Fix every correctness finding, then gate again.
One review round only.

## 7. Record

1. In the issue, set `Status: done (YYYY-MM-DD)`. Under `## Comments`, append
   a dated entry: what was built, where it lives, which check covers it.
2. Commit on the current branch (no new branches). Conventional commit; the
   subject names the behaviour, the body names the issue path. The issue file
   goes in this commit.
3. Append one line to `.scratch/issue-loop/log.md`:
   `YYYY-MM-DD | <issue path> | done | <commit sha> | <one-line note>`.
   Commit it on its own: `chore(issue-loop): log <issue path>`.
   Leave nothing uncommitted.
4. End your final message with the result block (§9).

## 8. Escalate rather than retry

Escalate when:

- the gate rejected two attempts on the same cause;
- the issue needs a product or design decision that isn't written down;
- no check you can run can verify the acceptance;
- the change would spread well beyond the files the issue implies (split it);
- the issue needs a deploy, a cloud resource, a paid API call, or a tool you
  are not allowed to run.

To escalate:

1. Clear uncommitted work. Worth keeping:
   `git stash push --include-untracked -m "issue-loop: <issue path>"` and put
   the stash name in the comment. Otherwise discard it.
2. Set the issue to `Status: needs-info` (a question someone can answer) or
   `needs-human` (a person has to do it). Append the exact question or
   blocker under `## Comments`, dated.
3. Append an `escalated` line to `.scratch/issue-loop/log.md`.
4. Commit issue + log together: `chore(backlog): escalate <issue path>`.
5. End with the result block (§9), outcome `escalated`.

Escalation is a valid result, not a failure.

## 9. Result block

Every run ends its final message with this block, filled in, as the very last
thing. The factory checks every field against git and the files; a claim that
doesn't hold sends the run back once, then escalates.

````
```factory-result
{
  "issue": ".scratch/<feature>/issues/NN-slug.md",
  "outcome": "done",
  "commit": "<sha of the work commit, or null when escalating>",
  "filesChanged": ["every path in git diff --name-only <start>..HEAD"],
  "checks": [{ "command": "{{gate}}", "passed": true }],
  "question": null
}
```
````

- `issue`: the path exactly as given.
- `outcome`: `done` or `escalated`. On `escalated`, `question` is the question
  you wrote under Comments.
- `filesChanged`: from `git diff --name-only <sha before your first
  commit>..HEAD`, including the issue file and `log.md`. Not from memory.
- `checks`: the commands you ran and whether they passed.

The factory checks: on `done`, a new commit exists, the issue says `done`,
`git status` is empty, `filesChanged` equals the diff and the gate passes when
it runs it; on `escalated`, the issue is `needs-info` or `needs-human`, a new
comment is under `## Comments` and `git status` is empty.
