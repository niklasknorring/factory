# One correction, then escalate

Status: done (2026-10-07)

Depends on 08. Stories 29–31, 35.

## What

- A failed verify resumes the same session (`--resume <session id>`) with a
  correction prompt that names each failed gate and its detail. Then verify
  again. This is the `correct` phase.
- A second failed verify escalates: stash leftovers as `factory/<run-id>`,
  set the issue to the contract's first escalated status, append a dated
  comment listing the failed gates, and commit that file alone with the
  contract's backlog commit prefix.
- If the agent itself escalated (envelope outcome `escalated`), verify that
  it did it fully (status set, question written, tree clean) instead.
- The issue-file edit uses a writer that changes only the status line and
  appends the comment; everything else stays byte-identical.

## Acceptance

- State machine tests (table-driven, pure): pass; fail → correct → pass;
  fail → correct → fail → escalate; agent-escalated complete; agent-escalated
  incomplete.
- Writer round-trip test: untouched parts byte-identical, `done (date)`
  format preserved where present.
- Integration test with a fake agent and temp repo: escalation leaves a clean
  tree and exactly one new backlog commit.
- `npm run gate` green.

## Comments

2026-10-07 — Built.

- `src/core/runflow.ts`: `nextStep` (table-tested) and `correctionPrompt`.
- Runner: failed verify → `correct` phase resumes the same session
  (`--resume <session id>`) with the failed checks; verify again; second
  failure → `escalate` phase. A correction that crashes is still verified
  (and escalates). Cost and turns add up over agent + correction.
- Factory escalation: stash leftovers as `factory/<run-id>`, set the
  contract's first escalated status, append a dated comment listing the
  failed checks (and the stash), commit only the issue file with the
  backlog prefix. Run status `escalated` (UI: "Escalated, waiting on you").
- `src/core/issue-writer.ts` (`setStatus`, `appendComment`, `commentsOf`):
  byte-preserving, header-only, re-reads the written line with the contract's
  pattern and refuses if it doesn't read back. New optional contract field
  `status.format` ({ plain, dated }, defaults match riddarhuset2); the contract
  loader rejects a format the pattern can't read. Issue 11 can reuse the writer.
- Browser-checked on the sandbox with the acting fake: lie → correction →
  done; lie twice → escalated, issue set to needs-info with the comment,
  one backlog commit, stash named, tree clean.
