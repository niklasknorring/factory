# Read-only backlog board

Status: done (2026-10-07)

Depends on 01. PRD module 2, stories 3, 4, 5, 9, 10.

## What

The board shows a target's issues, read from its markdown files through the
contract's patterns.

- Pure backlog reader: files → issues `{ path, feature, number, title,
  status, statusDate?, dependsOn[], independent, hasAcceptance }`. Title is
  the first `# ` heading. `Depends on 09, 11.` yields both numbers.
- Pickability and pick order in a pure function, using the target's rule:
  status is pickable, every dependency in the same feature is done; prefer
  `Independent.`, then lowest number; never pick statuses in `neverPick`.
  A dependency that does not exist makes the issue blocked, with the reason.
- A backlog pattern that matches files but finds no `Status:` line in any of
  them is an error shown in the UI, never an empty board.
- `GET /api/targets/:name/backlog` returns issues, pick order and counts.
- Board: target selected in the rail; lanes by status; within a lane,
  grouped by feature. Card shows number, title, lamp, "Next" marker for the
  first pickable issue, and "Blocked by 03" when blocked. Header shows counts
  per status. A "Next up" strip lists the first five in pick order.

## Acceptance

- Unit tests with fixture issue files copied from riddarhuset2's real
  formats: `done (2026-09-21)`, `Depends on 02. PRD §1.`, `Depends on 09, 11.`,
  `Independent.`, missing `## Acceptance`, an existing `## Comments` section.
- Pick-order tests: dependency not done → blocked; Independent before lower
  numbers; neverPick statuses excluded; missing dependency → blocked with reason.
- Against the real riddarhuset2 checkout the board shows the same per-status
  counts as `grep -h "^Status:" .scratch/*/issues/*.md` (record both).
- Screenshot of the board, light and dark, and at 390px width.
- `npm run gate` green.

## Comments

2026-10-07 — Built.

- `src/core/glob.ts` (single-segment `*`, no dependency), `src/core/backlog.ts`
  (`parseIssue`, `readBacklog`, `planBacklog`). Header-only parsing: text before
  the first `## ` heading, so quotes under Comments never count. Titles that
  repeat the file's number ("04 — …") drop it.
- `GET /api/targets/:name/backlog` → `{ issues, pickOrder, lanes }`; 404/409
  with `{ errors }` otherwise.
- Board: per-status summary, "Next up" (first five), lanes grouped by feature,
  "Runs next", "Blocked by 01", missing-dependency warning, done date, "No
  acceptance section" on ready issues. Lanes scroll sideways; stacked below 40rem.
- Real-data check against a copy of riddarhuset2's `.scratch/` + the fixture
  contract: board 8 ready-for-agent / 9 ready-for-human / 6 needs-triage /
  1 wontfix / 3 done = `grep -h "^Status:" .scratch/*/issues/*.md` exactly.
- Found while checking: several older riddarhuset2 issues
  (lineage-bundle-escape-hatch, read-time-descriptor-classification) state
  dependencies only in prose, so they show as runnable — same as
  `/issue-loop` would. Fix belongs in riddarhuset2's backlog, not here.
