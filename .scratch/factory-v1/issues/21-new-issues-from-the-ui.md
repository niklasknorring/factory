# Create backlog issues from the UI: intake chat and a quick form

Status: done (2026-10-08)

Independent. Asked for by the owner (2026-10-08): a CI failure in
sporttibetsit had no way into the backlog from the factory, and creating an
issue meant leaving for a Claude Code session.

## What

A **New issue** tab per target with two ways in:

- **Intake chat.** Paste a log or describe a problem. An agent reads the
  target's code (read-only, same flags as the triage chat), asks back, and
  proposes one or more issues in a `factory-intake` block: a feature folder
  plus `newIssues` in the triage chat's shape. Apply writes them and commits
  only those files as one backlog commit. **Apply and run** also starts the
  issue loop on the first new issue that can run. Each intake conversation is
  a draft with its own kept session. Open drafts are listed on the tab and can
  be discarded.
- **Quick form.** Feature folder, title, status, body. It goes through the
  same writer and checks, and also offers "and run".

The folder comes from the contract's backlog glob: the one wildcard folder
segment is the feature. The proposal names an existing or a new folder, and
the owner can change it before applying. Numbers continue after the highest
number in that folder.

## Decisions (2026-10-08)

- Chat plus form (owner's choice). This reverses the PRD's "writing issues
  from the UI" out-of-scope line, for issues only. PRDs stay in Claude Code.
- Apply and run, in one click.
- The agent proposes the folder and the owner can change it.

## Acceptance

- Pure tests: folder from glob (wildcard segment, prefix segments, no
  wildcard, more than one wildcard refused), file names checked against the
  glob's last segment, numbering, and the status line reading back.
- Intake parser tests: a valid block, a bad feature or slug, junk shown as
  text and never applied.
- API tests on a temp repo with the fake agent: a draft keeps one session
  across turns. Apply makes one commit with only the new files, and the tree
  is clean. Apply with run starts a run on the new issue. Writes are refused
  while a run is active and when a file already exists. The form makes one
  commit. Discard forgets the draft.
- Checked in the browser on the sandbox target.
- `npm run gate` green.

## Comments

2026-10-08 — Built.

- Core: `src/core/new-issue.ts` (folder from glob, `parseIntake`,
  `planNewIssues`, `slugOf`). New-issue validation and file writing are
  shared with the triage chat (`parseNewIssues`, `newIssueFiles` in
  `triage-proposal.ts`).
- Driver: `ChatService.sendIntake` / `applyIntake` / `forgetIntake`. Drafts
  reuse the chat tables under `intake:<id>`. `commitNewFiles` commits only
  the new files and undoes them if the commit fails.
- API: `GET intake/info`, `GET`/`POST intake`, `intake/stop`,
  `intake/apply` (`feature`, `run`), `intake/discard`, `POST issues`.
- UI: New issue tab (`ui/src/NewIssuePage.tsx`). `Chat` is generalised over
  `{ base, params }`.
- Tests: `test/new-issue.test.ts`, `test/intake-api.test.ts`. "Apply and
  run" is tested with a stub runner that records the issue it was given.
- Browser: a second instance on :4710 with a sandbox copy of the fixture
  target and the fake agent, driven by headless Chrome at 1440 and 390 px.
  Draft → answer → proposal → Create made one commit with the new file and
  left the tree clean. The form at 390 px made one commit. No console errors
  apart from the favicon 404, which the main instance has too.
