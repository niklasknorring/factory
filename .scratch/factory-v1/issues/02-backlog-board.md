# Read-only backlog board

Status: ready-for-agent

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
