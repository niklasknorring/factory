# Issue loop files work it discovers as new issues

Status: needs-triage

Independent. Asked for by the owner (2026-10-12), after comparing the
factory's backlog with Beads (Steve Yegge, "Introducing Beads: a coding agent
memory system"). Its central idea is a `discovered-from` link: when an agent
runs into a side problem mid-task, it files an issue and carries on, so the
work is neither lost nor smuggled into the current diff.

## What

Today a run that spots unrelated work can only note it under the issue's
`## Comments` (family-tree's issue-loop skill §4: "Note anything else you spot
as a follow-up under the issue's `## Comments`"). The issue is then `done`, so
the note is invisible to the board, the picker and the inbox. Nobody reads it
again.

Proposal, generic (no target knowledge in the factory):

- **Envelope.** `factory-result` gains an optional `discovered` array in the
  `newIssues` shape (`slug`, `title`, `body`), plus an optional `feature`
  per entry (default: the run's issue's feature folder). Accepted with
  either outcome, `done` or `escalated`.
- **The agent doesn't write the files.** After verification, the factory
  writes them with the existing new-issue writer (`planNewIssues`): numbered
  after the highest in the folder, status line in the contract's format, a
  header line `Discovered from <issue path>` and the run id. One backlog
  commit, separate from the agent's commit, so `envelope_matches_diff` is
  unchanged and the factory keeps status lines and numbering in its own hands
  (as with triage proposals).
- **Status.** The contract names it: `discovered.status`, which must be in
  `status.neverPick` (refused otherwise), so discovered work always waits for
  a human. Without the field, `discovered` entries are shown on the run page
  but not written.
- **UI.** The run page lists what the run discovered, with links. The board
  marks discovered issues (e.g. "från …" / "from <issue>") and the issue page
  shows the back-link; the source issue's page lists issues discovered from it.
- **Limits.** At most N entries per run (contract, default 5); more is a sign
  the issue was too big, and the extra entries are shown, not written. A
  malformed entry is reported on the run page; it doesn't fail the run.

Follow-ups in the targets (their own backlogs, not this repo): family-tree
and tree-cms `issue-loop` skills replace "note it under Comments" with "put it
in `discovered`", and their `factory.config.json` gets `discovered.status`
(`needs-triage`).

## Acceptance

- `parseEnvelope` accepts a `discovered` array and rejects malformed entries
  with a reason; an envelope without it parses as before (test).
- With `discovered.status: "needs-triage"`, a fake-claude run whose envelope
  lists two discovered issues ends with: the agent's commit, then one backlog
  commit adding two files numbered after the folder's highest, each with the
  status line and `Discovered from <path>` in its header (test with the
  fake-claude fixture).
- A contract whose `discovered.status` is pickable is refused by
  `parseContract` (test).
- Without `discovered.status`, nothing is written and the run page shows the
  entries (test).
- The run page and issue page show the discovered issues and the back-link
  (`npm run dev`, checked by hand; describe under Comments).
- `npm run gate` passes.

## Comments
