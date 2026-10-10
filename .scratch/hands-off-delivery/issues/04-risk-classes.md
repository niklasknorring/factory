# Risk classes

Status: needs-triage

Independent.

## What

Optional contract key `risk: { paths: [glob], needs: "approval" | "evidence" }`. For sporttibetsit: model/calibration code, `scripts/`, `public/*.json`, Cosmos helpers. A diff touching risky paths becomes `awaiting-approval` with a one-click approve/reject.

## Acceptance

- A diff matching `risk.paths` puts the run in `awaiting-approval`.
- Approve continues; reject discards with a reason.
- A diff touching no risky paths is unaffected.
- Contract test covers the new key.
- `npm run gate` green.
