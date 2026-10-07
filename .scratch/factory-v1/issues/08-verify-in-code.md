# Verify the result in code

Status: done (2026-10-07)

Depends on 05. PRD module 6 and "Result envelope", stories 22, 25–28.

## What

After the agent finishes, the driver checks the claims itself (SSSF-derived
gates). Each gate returns `{ name, passed, detail }`, stored in a
`gate_results` table and shown in the run view.

- `envelope_present`: the final message has a valid `factory-result` block.
- `gate_passes`: runs the contract's gate command in the target; output kept.
- `commit_exists`: HEAD moved since preflight (outcome `done`).
- `status_is`: the issue file's status is done (or an escalated status for
  outcome `escalated`).
- `tree_clean`.
- `envelope_matches_diff`: files in the envelope equal files changed since
  the recorded HEAD.
- Verify is its own phase. All pass → run `done`. Any fail → run
  `verify-failed` (correction comes in 09).

## Acceptance

- Tests per gate, pass and fail, against a temp git repo and fake gate
  commands (`exit 0` / `exit 1`).
- An envelope claiming files the diff doesn't contain fails
  `envelope_matches_diff` with both lists in `detail`.
- Gate output visible in the run view (screenshot).
- `npm run gate` green.

## Comments

2026-10-07 — Built.

- `src/core/envelope.ts`: parses the last ```factory-result block of the final
  message; missing block, bad JSON and each missing field explained.
- `src/driver/gates.ts` (SSSF-derived), each `{ name, passed, detail }`:
  - always `envelope_present` (also fails if it names another issue);
  - outcome done: `commit_exists` (and the named commit is among the new
    ones), `status_is` done, `tree_clean`, `envelope_matches_diff` (both
    directions listed), `gate_passes` (runs the contract's gate in its own
    process group with the loop's timeout; output tail kept);
  - outcome escalated: `status_is` escalated, `question_written` (Comments
    grew since `headAtStart`), `tree_clean`.
- `gate_results` table; verify is its own phase; run view returns `gates`.
- UI: "Checks" per attempt with plain names, first line of detail, full
  output expandable.
- Tests (`test/verify.test.ts`) drive an acting fake agent
  (`test/fixtures/fake-agent.mjs`) on temp git repos: truthful work, a lying
  claim, no block, claim without work, failing gate command, agent escalation
  complete and sloppy.
