# Load a target's contract and show whether it is valid

Status: ready-for-agent

Independent. PRD §"Target contract (v1)", stories 1–2.

## What

Each target listed in `factory.json` has a contract file at its root
(`factory.config.json`, shape in the PRD). The factory loads and validates it
and the rail shows the result per target.

- A pure loader: contract text in → typed `TargetContract` or a list of every
  problem (missing field, bad regex, unknown status in `neverPick`, …). Same
  "collect all errors" style as `parseConfig`.
- Patterns are compiled once at load; an invalid regex is a validation error,
  not a crash.
- `/api/targets` adds the contract state per target: `valid`, `missing`
  (no file), or `invalid` with the error list.
- Rail: green lamp "Ready" / red lamp "Contract invalid" with the errors
  listed under the target / red lamp "No factory.config.json in <path>".
- A fixture contract matching riddarhuset2's current format lives under
  `test/fixtures/` (riddarhuset2 itself gets its real file in its own issue).

## Acceptance

- Unit tests: a valid contract; each kind of invalid field reported; several
  problems reported at once; an invalid regex reported with its field name.
- `/api/targets` returns `contract: { state, errors? }` per target (API test
  with temp dirs holding valid, invalid and missing contracts).
- The rail shows the three states with text beside the lamp (screenshot).
- `npm run gate` green.
