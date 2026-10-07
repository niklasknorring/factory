# Spike: can a run use a cloud session?

Status: needs-triage

Depends on 05. Parked: local first (decided 2026-10-07).

## What

Run one trivial issue with `claude --cloud` (or `--environment` for a
self-hosted environment) and record:

- whether `-p` with `--output-format stream-json` streams events from a cloud
  session, or only a final result;
- how the result comes back (branch name, commit, PR) and how to detect the
  session finished;
- whether the target's setup (database, secrets, data, Stop hook) can exist
  in the environment.

Decide whether a cloud executor is worth it per target.

## Acceptance

- Findings written under Comments, with the commands used.
- A decision: build 18, change it, or close it.
