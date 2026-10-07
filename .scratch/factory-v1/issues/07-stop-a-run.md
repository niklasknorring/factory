# Stop a run and leave the tree clean

Status: ready-for-agent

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
