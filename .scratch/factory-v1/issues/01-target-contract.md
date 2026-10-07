# Load a target's contract and show whether it is valid

Status: done (2026-10-07)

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

## Comments

2026-10-07 — Built.

- `src/core/contract.ts`: `parseContract` (collects every problem; invalid
  regex and missing capture groups reported by field; contradictory status
  sets rejected) and `loadContract` (`valid` / `missing` / `invalid`).
  Patterns compile with the `m` flag.
- Contract changes vs the PRD draft, synced into PRD, README and riddarhuset2's
  issue: `dependsOn` captures the whole list (`^Depends on ([0-9, ]+)`);
  new optional `status.human` and `acceptance`.
- `/api/targets` adds `contract: { state, errors? }`.
- Rail shows lamp + "Ready" / "Contract invalid" / "No factory.config.json" /
  "Folder not found". Deviation: the error list is shown in the board panel
  for the selected target, not under the rail entry — showing it in both was
  noisy and the rail got too long.
- Tests: `test/contract.test.ts`, `test/app.test.ts` (temp dirs with valid,
  invalid, missing contracts). Screenshots of all states checked
  (light, dark, 390px). `FACTORY_CONFIG` env var added so a second instance
  can run on another port.
