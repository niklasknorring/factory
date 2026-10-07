# Verify the result in code

Status: ready-for-agent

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
