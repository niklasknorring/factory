# Preflight before a run

Status: done (2026-10-07)

Depends on 05. PRD "Run semantics", stories 17, 18.

## What

Before starting, code checks and refuses with a precise reason:

- the target's contract is valid;
- the working tree is clean (list the dirty files);
- the current branch is the contract's branch;
- the issue is still pickable (re-read from disk, not from the board's cache);
- no other run is active for this target (one-run lock, survives a page reload).

HEAD at start is recorded on the run. Preflight is its own phase in the trace.

## Acceptance

- Tests against a temp git repo: each refusal reason, and a pass.
- Two start requests at once for the same target: exactly one starts (test).
- The UI shows the refusal reason and the dirty file list (screenshot).
- `npm run gate` green.

## Comments

2026-10-07 — Built.

- `src/driver/preflight.ts` + `src/driver/git.ts`: contract valid, issue
  re-read from disk and still pickable, tree clean (untracked files count:
  an agent's `git add -A` would sweep them up), on the contract's branch,
  repo has a HEAD. Every failed check is reported at once; dirty files listed.
- Runner takes the per-target lock before its first await, then runs
  preflight as its own phase. Refusals are recorded runs (status failed,
  "preflight: …") so the history shows attempts. HEAD stored as `headAtStart`.
- API: 409 with `errors` and `dirty`; UI shows "Not started." with reasons and
  a collapsible file list next to the Run button.
- Tests on temp git repos: dirty (tracked + untracked), wrong branch, issue
  flipped on disk, broken repo, two simultaneous starts → exactly one.
- Dry run against real riddarhuset2: refused, dirty = factory.config.json,
  riddarhuset2.code-workspace (both untracked).
