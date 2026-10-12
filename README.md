# Factory

Local control panel for coding-agent issue loops. It reads a target repo's
markdown backlog, runs Claude Code headless on one issue at a time, checks
the result in code, and shows progress in a web UI on `127.0.0.1`.

Status: scaffold. See `.scratch/factory-v1/PRD.md` for the plan.

```
npm install
cp factory.example.json factory.json   # set your target paths
npm run dev                            # open http://127.0.0.1:4701
```

## Making a repo a target

Add it to `factory.json`, then put a `factory.config.json` at the repo's root:

```json
{
  "backlog": ".scratch/*/issues/*.md",
  "status": {
    "pattern": "^Status: ([a-z-]+)(?: \\((\\d{4}-\\d{2}-\\d{2})\\))?",
    "pickable": ["ready-for-agent"],
    "done": "done",
    "escalated": ["needs-info", "needs-human"],
    "human": ["ready-for-human", "needs-triage"],
    "neverPick": ["needs-info", "needs-human", "ready-for-human", "wontfix", "needs-triage"]
  },
  "dependsOn": "^Depends on ([0-9, ]+)",
  "independent": "\\bIndependent\\.",
  "comments": "## Comments",
  "acceptance": "## Acceptance",
  "loops": {
    "issue": { "command": "/issue-loop {path}", "gate": "npm run gate:app", "timeoutSeconds": 7200 }
  },
  "branch": "main",
  "backlogCommitPrefix": "chore(backlog):"
}
```

- `backlog`: glob from the repo root; `*` matches within one path segment.
  Directory wildcards name the feature (`.scratch/<feature>/issues/…`).
- Patterns are regular expressions, matched per line (`^` = line start),
  and only in an issue's header: the text before its first `## ` heading.
- `status.pattern`: group 1 is the status, optional group 2 a date.
- `dependsOn`: group 1 is the list; every number in it is a dependency on the
  issue with that number in the same feature.
- `human` (optional) marks statuses that mean it is your turn;
  `acceptance` (optional) defaults to `## Acceptance`.
- `status.format` (optional, `{ plain, dated }`) is how the factory writes a
  status line when it escalates or triages; defaults `Status: {status}` and
  `Status: {status} ({date})`. It must read back with `status.pattern`.
- Per loop: `timeoutSeconds` caps the whole run (it is then stopped and
  cleaned up like a manual stop); `stallSeconds` (default 600) is how long
  the agent may be silent before the run page warns; `maxBudgetUsd` is passed
  to `--max-budget-usd`.
- Per loop, for headless permissions: `permissionMode` (`--permission-mode`;
  `bypassPermissions` is refused), `allowedTools` / `disallowedTools`
  (`--allowedTools` / `--disallowedTools`, e.g. `"Bash(npm run *)"`), and
  `settingSources` (`--setting-sources`). `["project", "local"]` keeps your
  user-level hooks and plugins out of runs: in a test it dropped plugins from
  9 to 3 and the start-up cost of a trivial run from $0.33 to $0.06.
- Per loop, for the model: `model` (`--model`, e.g. `"sonnet"`) and `effort`
  (`--effort`: `low`, `medium`, `high`, `xhigh`, `max`). Unset, the CLI's
  defaults apply. Each turn re-reads the whole context, so a run's cost is
  roughly turns × context × model price: the model choice multiplies all of it.
  Read-only commands (`git log`, `ls`…) are allowed by Claude Code anyway.
- An issue runs when its status is pickable and every dependency is `done`.
  Order: `Independent.` issues first, then the lowest number.

## Running agents

"Run" on a ready issue starts `claude -p "<loop command>"` in the target repo,
with `--output-format stream-json --verbose --session-id <uuid>` (and
`--max-budget-usd` when the loop sets `maxBudgetUsd`). It uses your Claude Code
login; no API key. The target's own skills, CLAUDE.md, settings and hooks load,
and so do your user-level ones.

- Run history: `dataDir/factory.sqlite`; the raw stream of each run:
  `dataDir/runs/<run id>.jsonl`.
- After the agent's final result, the run stays in a "Stop hook" phase until
  the process exits, so a slow Stop hook in the target is visible as such.
- Tool calls that headless mode refused are listed on the run page, split
  into the commands Claude Code checks one by one, each with a suggested
  pattern. "Allow in future runs" adds it to the loop's `allowedTools` in the
  target's `factory.config.json` and commits only that file.
- Cost is shown as the API-equivalent figure Claude Code reports. On a Claude
  plan it counts toward usage limits rather than being billed.
- `FACTORY_CLAUDE='["node","test/fixtures/fake-claude.mjs"]'` swaps in a fake
  agent that replays `FAKE_TRANSCRIPT` (see the script's header).

## Running issues one after another

"Run one after another" on the Board drains the ready issues of one feature
folder (an epic), or of the whole backlog, without you starting each run.

- Before each issue the backlog is re-read from disk, so an issue that just
  went `done` unblocks the next. Order is the normal pick order.
- It stops when nothing in scope can run, or as soon as a run ends anything
  but done: failed, stopped, timed out, or a preflight refusal (e.g. a dirty
  tree). An escalation stops it too, unless you untick "Stop when an issue
  escalates"; then it moves on to issues that don't depend on that one.
- Optional limits: issues, dollars spent, minutes. They are checked between
  issues; a running issue is never cut short by them (its own `timeoutSeconds`
  and `maxBudgetUsd` still apply).
- "Pause after this issue" lets the current run finish, then stops. "Stop run"
  on the run page stops it now, which ends the drain as well.
- Single runs, triage writes and pushes are refused while a drain is on.
- API: `POST /api/targets/:name/drain` with `{ feature, maxIssues, maxCostUsd,
  maxMinutes, stopOnEscalation }` (all optional), `POST …/drain/pause`; the
  current or last drain is `drain` on `GET /api/targets`.
- A drain lives in the server's memory: restarting the factory ends it (the
  open run is closed as interrupted, as always).

## Triage on the issue page

- **Triage** sets an issue's status and/or adds a dated note, committed as one
  backlog commit touching only that file.
- **Talk it through** is a chat with an agent about the issue. Each message is
  one `claude -p` turn in the target; the first starts a session, later ones
  `--resume` it, so each issue keeps one conversation, across server restarts
  too. Transcripts live in `dataDir/factory.sqlite`.
- The chat agent can only read: `Edit`/`Write` are disallowed, other writes are
  refused headless, MCP servers are off (`--strict-mcp-config`), and only the
  target's project settings load. If files change anyway, the reply says which.
- It may end a reply with a `factory-triage` block proposing a note, a status,
  new issue text (above Comments) and new issues. The page shows it as a diff;
  **Apply** writes it and commits the issue plus any new issue files in one
  backlog commit. The factory keeps the status line and Comments in its own
  hands, numbers new issues after the highest in the folder, and refuses a
  proposal once the issue has changed since it was made.
- Code is never changed in the chat; agreed work goes to the issue loop.
- Every agent the factory starts gets `FACTORY_SESSION=run` or
  `FACTORY_SESSION=chat` in its environment, and so do the target's hooks. A
  target can use it to skip work that only makes sense after edits, e.g. a
  heavy Stop hook, in chat turns.

## New issues

The **New issue** tab adds to a target's backlog without leaving the factory.

- **Describe the problem** is an intake chat. Paste an error or describe
  what should change. The agent reads the code (with the same read-only
  limits as the triage chat), asks what it needs and ends with a
  `factory-intake` block: a feature folder and new issues in the triage
  chat's `newIssues` shape. **Create** writes them, numbered after the
  highest number in that folder, and commits only those files as one
  backlog commit. **Create and run** also starts the issue loop on the first
  new issue that can run. You can change the folder before creating.
- Each conversation is a draft with its own kept session. Open drafts are
  listed on the tab until you create their issues or discard them.
- **Write it yourself** is a form (folder, title, status, text) for an
  issue you already know. It goes through the same writer and checks.
- The folder comes from the contract's `backlog` glob: its one wildcard
  folder segment is the feature. The file name must match the glob's last
  segment, and the status line must read back with `status.pattern`.
- Nothing is written while a run is active on the target.

## Pushing

A target can let the factory push its branch:

```json
"push": { "remote": "origin", "gate": "npm run gate" }
```

Its **Push** tab shows the local commits the remote doesn't have, the
remote's commits this branch doesn't have yet, and any uncommitted files.
**Commit these** commits the files you tick, with your own message.
**Push** takes two clicks. It refuses during a run, off the contract's
branch, with uncommitted files, or when HEAD moved since you looked. Then:

1. Fetch.
2. If the remote moved, rebase onto it. A conflict aborts the rebase and
   leaves the tree as it was.
3. Run `push.gate`, if set, on exactly what will be pushed.
4. `git push <remote> HEAD:<branch>`.

Pushes are never forced. Runs and backlog writes wait while a push runs.
Git uses your own credentials and never prompts (`GIT_TERMINAL_PROMPT=0`),
so a missing login fails with git's message. Agents still can't push: that
stays in each target's `disallowedTools`.

Some designs (envelope + gates, SQLite trace, in-session correction) are
derived from [Super Simple Software Factory](https://github.com/disler/super-simple-software-factory) (MIT).
