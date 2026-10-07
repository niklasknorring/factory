# First real run against riddarhuset2

Status: done (2026-10-07)

Depends on 08, 09. Also needs riddarhuset2's `.scratch/factory-target/issues/01-factory-contract-and-envelope.md`.

## What

The owner picks a trivial ready-for-agent issue in riddarhuset2 and runs it
from the factory UI with a real model, end to end.

## Acceptance

- The run goes preflight → agent → stop-hook → verify → done (or escalates
  with a sensible reason), and the commit lands on riddarhuset2's `main`.
- Cost and duration recorded; anything surprising written under Comments as
  new issues.

## Comments

2026-10-07 — First real run, started by the owner from the UI on
`genealogist-operations/01-annotation-anchor-survives-reingest.md`.

- preflight → agent (4 min 12 s) → stop-hook (0.4 s) → verify (17 s) → done.
  All six checks passed on the first attempt: result block, 2 new commits
  (work + `chore(issue-loop): log …`), issue done, tree clean, 6 files as
  claimed, `npm run gate:app` passed when the factory ran it.
- $1.17 API-equivalent, 37 turns, no correction needed.
- 5 tool calls denied, none blocking (the agent found another way):
  `npx eslint` → now allowed in riddarhuset2's contract; `sed -i` /
  `cat > file` ×3 → deliberately left denied (Edit/Write tools do this);
  a `git diff; … | xargs cat` chain → left denied (xargs can run anything).
- The agent wrote an honest comment on what it could not verify (no
  annotation table yet, did not run `db:reload-corpus` by hand).
