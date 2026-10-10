# PRD: Hands-off delivery (ask → deployed)

Status: needs-triage
Created: 2026-10-08
Origin: design conversation in the sporttibetsit repo (Factory vs Claude Code on the web).

## Problem Statement

Factory v1 ends in a local commit plus a manual push. The product owner still
writes the acceptance criteria, judges the result by reading code, and deploys
by hand. The goal is: product owner asks => new deployed version with the ask
implemented, as hands-off as possible.

## Solution

Close the gaps in order of leverage. Risk classes decide how much sign-off a
change needs.

- Low-risk: ask → approved criteria → build → gate → preview check → merge → deploy → health check, no human step after the criteria.
- Risky (model calibration, data scripts, live APIs, DB): stops for one-click approval with evidence.

| # | Issue | Depends on |
|---|-------|------------|
| 01 | Acceptance-criteria approval | v1 21 |
| 02 | Preview deployment | v1 22 |
| 03 | Smoke and browser check | 02 |
| 04 | Risk classes | none |
| 05 | Auto-merge, deploy, rollback | 03, 04 |
| 06 | Preview feedback loop | 01, 02 |

## Out of Scope

- Cloud executor (v1 17/18).
- Changing any target's domain rules.
