# Stop a run and leave the tree clean

Status: done (2026-10-07)

Depends on 05. Stories 15, 16.

## What

- "Stop" on the live run kills the agent process (and its children).
- Any uncommitted changes are stashed as `factory/<run-id>`, including
  untracked files; the run records the stash name.
- The run ends as `aborted`; the UI says which stash holds the partial work.
- Commits the agent already made are left as they are and listed on the run.

## Acceptance

- Test with a fake agent that writes files and hangs: stop leaves a clean
  tree, the stash exists with those files, run status `aborted`.
- No process from the run is still alive after stop (test checks the pid group).
- `npm run gate` green.

## Comments

2026-10-07 — Built.

- Executor `stop(graceMs)`: SIGTERM to the agent's process group, SIGKILL
  after the grace period (5 s default). The agent is spawned detached so the
  group includes its children (dev servers, test runs).
- Runner: on stop, after the process exits, `git stash push
  --include-untracked -m factory/<run-id>` if anything is uncommitted; commits
  since `headAtStart` are listed on the run (also recorded for normal runs).
  Run `aborted`, agent phase `aborted`.
- API `POST /api/runs/:id/stop` (202; 409 if not running). UI: "Stop run"
  needs a second click within 4 s; the run page then shows Stopped, the
  commits, and the stash name with how to restore it.
- Tests: fake agent that commits one file, leaves one uncommitted and starts a
  child `sleep` → after stop: tree clean, stash holds the WIP file, commit
  kept, child dead. Fake that ignores SIGTERM → killed after the grace period.
- Found while testing: the hanging fake wasn't hanging (an unresolved promise
  holds no handle, so node exited when its child died); it now holds a timer.
- Browser-checked on the sandbox: refusal with file list; stop → Stopped,
  commit listed, stash named, `git status` clean, no `sleep` left.
