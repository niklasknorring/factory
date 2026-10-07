# Issue detail and "your queue"

Status: done (2026-10-07)

Depends on 02. Stories 6, 7.

## What

- Opening a card shows the issue's full markdown, rendered, including
  `## Comments`, plus its status, dependencies and pickability reason.
- A "Your queue" view lists `ready-for-human` and `needs-triage` issues
  (statuses taken from the contract, not hard-coded) across features, using
  the indigo "your turn" lamp.
- Detail has a stable URL so it can be linked and reloaded.

## Acceptance

- Detail renders headings, lists, code and Comments of a real riddarhuset2
  issue (screenshot).
- Your queue shows exactly the issues whose status is in the contract's
  human statuses (API test with fixtures).
- Reloading the detail URL shows the same issue.
- Keyboard: cards reachable and openable with Tab/Enter; focus visible.
- `npm run gate` green.

## Comments

2026-10-07 — Built.

- `GET /api/targets/:name/issue?path=` serves only paths the backlog glob
  matched (tests try `../` paths and the contract file: 404).
- `planBacklog` returns `yourQueue` from the contract's `status.human`.
- UI split into `TargetArea` (tabs: Board / Your queue with count), `Board`,
  `Queue`, `IssuePage` (facts: status, dependencies, "Can it run?" in one
  sentence, file; then the markdown via react-markdown + remark-gfm, no raw
  HTML). Place lives in the URL (`?target=&view=&issue=`) with pushState.
- Cards are real links stretched over the card; focus ring on the card.
- Browser-checked on riddarhuset2: Tab → card → Enter opens the issue;
  reload keeps it; Back returns to the board; queue shows 15 = grep count of
  ready-for-human + needs-triage; bad path shows the refusal. Screenshots
  light, dark, 390px.
- Found on real data: 3 of 4 `Independent.` markers in riddarhuset2 are
  mid-line ("PRD §5.1. Independent."). Contract pattern changed to
  `\bIndependent\.` in fixture, README, PRD, riddarhuset2's draft and its
  `factory.config.json`.
