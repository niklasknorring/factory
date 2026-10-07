# Escalation inbox

Status: done (2026-10-07)

Depends on 09, 11. Stories 19, 32–34.

## What

- An inbox of issues in an escalated status, each with the latest question
  (the last dated comment) and the run that escalated it.
- An answer form appends a dated comment ("Answer from the owner") and,
  if ticked, sets the issue back to the first pickable status.
- Committed like 11.

## Acceptance

- Inbox lists exactly the escalated issues (fixture test).
- Answering appends the comment and optionally flips the status in one
  commit (integration test).
- Screenshot of the inbox and the form.
- `npm run gate` green.

## Comments

2026-10-07 — Built (ahead of 11; see below).

- `planBacklog` returns `inbox` (issues in the contract's escalated
  statuses). `lastComment` (issue-writer) reads the newest dated comment,
  plain (`2026-10-07 — …`) or as a heading (`### 2026-10-07 — …`).
- `src/driver/issue-edit.ts` `editIssue`: status and/or dated comment,
  commit only that file with the contract's backlog prefix, refuse the
  owner's uncommitted edits, restore on a failed commit. This is the
  backend 11 needs too; 11 is now mostly a status dropdown.
- API: `GET /api/targets/:name/inbox` (issue, question, escalating run),
  `POST /api/targets/:name/answer` (`requeue` default true → first pickable
  status); refused while a run is active.
- UI: Inbox tab with a red count; each item shows the question as markdown,
  a link to the run, and an answer form with "Send it back to the agent".
- Browser-checked on the sandbox: a fake agent escalated; the inbox showed
  the question and run; answering committed `chore(backlog): answer …`, the
  issue went back to ready-for-agent with the answer under Comments, and the
  tab count dropped to 0.
