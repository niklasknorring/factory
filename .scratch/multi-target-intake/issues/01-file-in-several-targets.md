# File issues in several targets from one New issue prompt

Status: done (2026-10-17)

Independent. Asked for by the owner (2026-10-17): tree-cms and family-tree are
integrated projects in two repos. One prompt in New issue should be able to
file issues in both, and the feature should be generic and pluggable.

## What

Targets are grouped in `factory.json` (`groups`). An intake draft in one
member reads the others and proposes `also` parts, one per other target. One
Create commits to each target. `blockedBy` between new issues is written in
the waiting target's own words from its contract's `crossLink`. See README
"Filing in several targets from one prompt".

## Decisions (2026-10-17)

- Grouping lives in `factory.json`, not in contracts: it is about this
  machine's checkouts. The wording of "blocked by" lives in each contract,
  because the factory holds no target knowledge.
- All or nothing: commit per target in order, take back earlier commits if a
  later one fails (only while each is still the tip, only its new files).
- Only `blockedBy` crosses targets, and only to issues filed in the same
  proposal. Resolving blockers that already exist is the job of
  `.scratch/cross-target/issues/01-blocked-by-another-target.md`, which reads
  the same `Blocked by <path>` line.
- The draft lives in the target it was started in; the others are read-only.

## Acceptance

- Pure tests: planning per target, `blockedBy` wording and relative paths,
  refusals (no `crossLink`, unknown blocker, same target, cycle), parser, config
  groups, `crossLink` validation.
- API tests on two temp repos: both written, one commit each, trees clean;
  folder overrides; own part empty; rollback when the second commit fails;
  ungrouped / busy target refused with nothing written; run starts in the
  target that has a runnable issue.
- Checked in the browser on two sandbox targets.
- `npm run gate` green.

## Comments

2026-10-17 — Built.

- Core: `src/core/filing.ts` (`planFiling`), `parseIntake` `also`,
  `NewIssue.blockedBy`, contract `crossLink`, config `groups` / `peersOf`.
- Driver: `intakePreviewOf` / `applyIntake` over several targets,
  `takeBackCommit`. API: `intake/info` lists `peers`; `intake/apply` takes
  `folders`; `CreatedView.parts`, `run.target`.
- UI: the proposal has a section per target.
- Tests: `test/filing.test.ts`, `test/intake-multi-api.test.ts`,
  `test/config.test.ts`.
- Not done: a group isn't shown in the rail; a peer with an invalid
  contract is silently left out of the draft's choices.
