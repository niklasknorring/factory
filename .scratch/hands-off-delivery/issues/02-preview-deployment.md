# Preview deployment

Status: needs-triage

Depends on v1 22.

## What

After a green gate, push the commit to a preview branch and find the preview URL. Optional contract key `preview: { branch, urlFrom }`. Never forced, never on main.

## Acceptance

- Contract without `preview` behaves as today.
- With `preview`, the commit is pushed to the configured branch (no force) and the URL is recorded on the run.
- Pushing to the main branch is refused.
- Contract test covers the new key.
- `npm run gate` green.
