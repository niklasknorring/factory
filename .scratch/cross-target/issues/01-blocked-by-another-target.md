# Issues blocked by an issue in another target

Status: needs-triage

Independent. Asked for by the owner (2026-10-10): family-tree and tree-cms
must move in sync (tree-cms maintains the tree in Cosmos DB, family-tree
renders it).

## What

Both targets now use the same convention by hand: a waiting issue has
`Status: blocked` (in the contract's `neverPick`) and a header line
`Blocked by ../tree-cms/.scratch/cms-integration/issues/02-data-contract.md`
(a path relative to the target root). Nobody notices when the other side is
done, so issues stay blocked.

Generic proposal (no target knowledge in the factory):

- Contract field `blockedBy` (regex, group 1 = path relative to the target
  root, may leave it with `../`), resolved only against other registered
  targets' backlogs.
- The board shows a blocked issue with its blocker's live status, and an
  "unblock" action (backlog commit setting the contract's pickable status)
  once the blocker is `done`. Optionally automatic, per target.
- A feature folder with the same name in two targets is shown side by side.

## Acceptance

- Design decided (manual unblock vs automatic) and written into this issue;
  follow-up issues cut.

## Comments
