# Denied calls and "Allow in future runs" for Copilot

Status: needs-triage

Depends on 04. Shape depends on what 01 found about refused calls.

## What

- Refused tool calls from a Copilot run are listed on the run page like
  Claude's (v1 19).
- Suggestions in Copilot syntax: `shell(npm run:*)`, `write`, `url(…)`;
  read-only commands Copilot lets through on its own need nothing (list from
  01, not Claude's).
- "Allow in future runs" writes to the loop's `allowedTools` in Copilot
  syntax; refuses `--allow-all-tools`-equivalents and patterns in
  `disallowedTools`.
- UI copy names the agent, not "Claude Code".

## Acceptance

- Suggestion tests for the denials in the 01 fixtures.
- Allowing commits only the contract, as for Claude.
