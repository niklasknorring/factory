# Escalation inbox

Status: ready-for-agent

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
