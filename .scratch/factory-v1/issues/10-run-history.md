# Run history

Status: ready-for-agent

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
