# `agent` per loop, agent binaries in factory.json

Status: ready-for-agent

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
