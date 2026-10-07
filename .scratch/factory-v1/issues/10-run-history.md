# Run history

Status: done (2026-10-07)

Depends on 05. Stories 38, 39, 41.

## What

- A history list: issue, outcome, started, duration, cost, retries, commit.
- Opening a past run shows the same view as live, read from the trace store.
- Issue detail lists every run of that issue.

## Acceptance

- API tests over a seeded trace store: list order, filters by target and
  issue, replay returns the same events as were stored.
- Live and past run views are the same component (no second renderer).
- `npm run gate` green.

## Comments

2026-10-07 — Built.

- `TraceStore.listRuns(target, { issue, limit })`: newest first, with the
  number of correction phases per run. `GET /api/targets/:name/runs?issue=&limit=`.
- UI: a Runs tab (table: started, issue, outcome with the reason's first
  clause, time, cost, corrections, work commit +N) and "Runs of this issue"
  on the issue page. Rows open the run page — the same component as live,
  reading the same trace; its back link returns to where you came from.
- Preflight refusals show as "Not started" rather than "Failed".
- Run status labels/lamps now come from one `runStatusView` shared by the run
  page and the history.
- Browser-checked: 11 sandbox runs listed, a row opens its run and Back
  returns to the history; the issue page lists its runs; the owner's real
  riddarhuset2 history shows run 16 (Done, 4 min 31 s, $1.17, a1ab417 +1).
