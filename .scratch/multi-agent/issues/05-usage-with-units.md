# Usage with units, limits per unit

Status: needs-triage

Depends on 04.

## What

Runs store usage as `{ amount, unit }` (`usd`, `ai-credits`,
`premium-requests`) or none, instead of `costUsd`. Existing rows migrate to
`usd`.

- Run page and history show the unit; the "API-equivalent" note only for
  Claude. Copilot copy says what Copilot reports.
- Drain limits: `maxCostUsd` only applies to runs reporting `usd`; a drain
  over Copilot runs offers the units it can count (and issues/minutes always).
- Drain totals sum per unit, never across units.

## Acceptance

- Old runs show as before.
- A mixed drain (Claude + Copilot loops) shows two totals and stops only on
  the limit whose unit it can count.
