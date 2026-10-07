# Preflight before a run

Status: ready-for-agent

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
