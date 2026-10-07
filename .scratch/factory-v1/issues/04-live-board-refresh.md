# Board refreshes when issue files change

Status: done (2026-10-07)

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

## Comments

2026-10-07 — Built.

- `src/server/events.ts`: `EventBus` with typed `FactoryEvent`
  (`backlog-changed`, `targets-changed`) and a trailing `coalesce`.
- `src/server/watch.ts`: per target, watches the contract file (root,
  non-recursive) and the backlog glob's fixed prefix (`.scratch`,
  recursive, `.md` only). A contract change re-reads the glob and moves the
  backlog watch. Started in `main.ts`, so tests use `createApp` without it.
- `GET /api/events`: one SSE stream, `hello` on connect, `factory` events,
  `ping` every 15 s. Run events will use the same stream.
- UI: `useLive` (EventSource); quiet refetch on change (no "Reading…" flash);
  a reconnect triggers a resync since events sent while down are lost. Rail
  shows "Live, on this machine" / "Live updates paused. Reconnecting…".
- Browser-checked on a copy of riddarhuset2: status edit on the board in
  170–180 ms; 20 writes in 200 ms → 1 refetch; killing the server shows
  "paused", restarting recovers. SSE also verified through Vite's proxy (:4701).
- Bug found and fixed while testing: if a client disconnected while an event
  write was in flight, the handler armed a new 15 s ping timer after the
  abort and leaked it (the test suite took 16 s instead of 2 s). The loop now
  re-checks `aborted` before waiting.
- Flake found and fixed: macOS can deliver a test's setup writes late, so the
  burst test now settles 400 ms and counts only events after the burst starts
  (8/8 full-suite runs green).
