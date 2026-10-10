# Auto-merge, deploy, rollback

Status: needs-triage

Depends on 03 and 04.

## What

Optional contract key `deploy: { branch, health, autoMerge }`, with `autoMerge` off by default. After the merge, poll `health`. Failure creates a revert commit (never a force push) plus an escalation. Risky changes are never auto-merged.

## Acceptance

- With `autoMerge` off, nothing merges automatically.
- With it on, a green gate, green smoke and non-risky diff merge to `deploy.branch`.
- A failing health check produces a revert commit and an escalation.
- Risky diffs are never auto-merged.
- Contract test covers the new key.
- `npm run gate` green.
