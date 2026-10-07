# Issue detail and "your queue"

Status: ready-for-agent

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
