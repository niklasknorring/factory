# Push a target's commits from the UI

Status: done (2026-10-08)

Independent. Asked for by the owner (2026-10-08): runs and new issues end in
local commits, and deploying (for sporttibetsit, a push to main) still meant
leaving the factory for git.

## What

A **Push** tab per target that opted in, with the number of local commits
the remote doesn't have.

- It shows those commits, the remote's commits this branch doesn't have yet
  (e.g. a CI bot's), and any uncommitted files. **Commit these** commits the
  uncommitted files with the owner's message.
- **Push** checks there is no active run, the branch is the contract's, the
  tree is clean, and HEAD is still the one the owner saw. Then it fetches.
  If the remote moved, it rebases onto it, and a conflict aborts the rebase
  and leaves the tree clean. Then it runs the push gate, if the contract has
  one, and finally `git push <remote> HEAD:<branch>`. Never forced. Each step
  and its output show on the page.
- Runs, applies and new issues are refused while a push is in progress, and
  a push is refused while a run is.
- Git never prompts: `GIT_TERMINAL_PROMPT=0` and a timeout on network steps,
  so missing credentials fail with git's own message.

Contract, optional: `"push": { "remote": "origin", "gate": "npm run gate" }`.
Without it, the tab is hidden and the API refuses.

## Acceptance

- Contract tests: `push` is optional, `remote` must be a name, `gate` must be
  a string.
- API tests on a temp repo with a bare remote:
  - up to date;
  - ahead, then pushed;
  - behind and ahead, rebased then pushed;
  - a conflict is aborted, nothing is pushed and the tree is clean;
  - a red gate means nothing is pushed;
  - refused during a run, on a stale HEAD, and without a contract `push`;
  - commit these commits only what was listed.
- Checked in the browser on the sandbox.
- `npm run gate` green.

## Comments

2026-10-08 — Built.

- Contract: optional `push: { remote, gate? }` (`src/core/contract.ts`).
- Driver: `src/driver/push.ts` (`pushState`, `fetchRemote`, `commitFiles`,
  `pushBranch`). `git()` runs with `GIT_TERMINAL_PROMPT=0` and an optional
  timeout.
- API: `GET push` (`?fetch=1` asks the remote), `POST push/commit`,
  `POST push` with `head`. A per-target push lock is shared with runs,
  applies, triage, answers and new issues. `TargetView.pushable` and
  `pushing`.
- UI: Push tab with a count (`ui/src/PushPage.tsx`), and two-click push
  like Stop.
- Tests: `test/push-api.test.ts` uses a bare remote and a clone acting as CI.
- Browser: on the sandbox, with a bare remote and a CI clone, I committed a
  ticked file, then pushed: fetch, rebase over the CI commit, gate, push.
  The remote history is linear, and the tab count went to 0. I also checked
  the armed state and that the last result hides while a new push runs.
