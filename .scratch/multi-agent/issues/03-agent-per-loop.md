# `agent` per loop, agent binaries in factory.json

Status: done (2026-10-14)

Depends on 02.

## What

- Contract: optional `loops.<name>.agent` (`"claude"` default, or any
  registered adapter). Loop options are validated by that adapter: a Claude
  pattern in a Copilot loop, or `maxBudgetUsd` on an agent without a budget
  cap, is a contract error saying which field and why.
- `factory.json`: optional `agents: { "<name>": { "command": [...] } }`;
  default `["claude"]` for claude. `FACTORY_CLAUDE` keeps working (sets
  `agents.claude.command`) so tests don't change.
- The run record stores the agent name.
- README "Making a repo a target" documents `agent`.

## Acceptance

- A contract without `agent` behaves as today.
- Unknown agent name → contract error listing the known ones.
- Tests for each validation error.

## Comments

2026-10-14 — Built. `loops.<name>.agent` (default `claude`), checked by
that agent's `checkLoop`; plus `chatAgent` (default: the `issue` loop's
agent). `factory.json` `agents.<name>.command`; `FACTORY_<AGENT>` env vars
for fakes (`FACTORY_CLAUDE` unchanged). Runs store `agent`. Also: tool
patterns and models starting with `-` are refused for every agent (they
would be read as flags).
