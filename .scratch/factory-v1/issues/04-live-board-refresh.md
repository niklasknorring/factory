# Board refreshes when issue files change

Status: ready-for-agent

Depends on 02. Story 8.

## What

- The server watches each valid target's backlog files and pushes a
  "backlog changed" event over Server-Sent Events; the UI refetches.
- Bursts of changes (an agent editing several files) are coalesced.
- The SSE endpoint is the one later run events will also use; design it as a
  single event stream with typed events, not a one-off.

## Acceptance

- Editing a `Status:` line in a target issue file updates the board within
  2 seconds without reload (scripted browser check, record it).
- Twenty file writes within 200 ms cause at most two refetches (test).
- Losing the server connection shows "Live updates paused" and recovers when
  the server is back.
- `npm run gate` green.
