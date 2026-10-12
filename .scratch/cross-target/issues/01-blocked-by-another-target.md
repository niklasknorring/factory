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

2026-10-12 — Proposal from the Beads comparison (Beads computes "ready" from
a dependency graph, `bd ready`; here a cross-target block is prose that a
human has to notice). Not decided; for triage.

- **Resolve it in code first, unblock by hand.** Parse `blockedBy` from the
  header, resolve the path against the registered targets (refuse a path
  outside every target), read the blocker's status with *its* target's
  contract. The board shows the blocked issue with a lamp: blocker open /
  blocker done / blocker missing. One click "unblock" writes the pickable
  status as a backlog commit, as triage does today. This alone fixes "nobody
  notices".
- **Automatic later, opt-in per target** (`"autoUnblock": true`): on board
  refresh, a blocked issue whose blocker is `done` gets the pickable status
  in a backlog commit. Only after the manual version has been used for a
  while, since an auto-unblock in one target can start a drain run there.
- **A missing or unparseable blocker is shown, never guessed**: the issue
  stays blocked with a "blocker not found" lamp.
- **Out of scope for now:** side-by-side feature folders (nice to have, not
  needed to unstick issues), and `Depends on` across feature folders in the
  same target.
- Once it exists, the "When that issue is done, set this one to
  ready-for-agent" lines in family-tree's and tree-cms's CLAUDE.md can say
  "the factory shows it" instead.
