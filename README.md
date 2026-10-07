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

Some designs (envelope + gates, SQLite trace, in-session correction) are
derived from [Super Simple Software Factory](https://github.com/disler/super-simple-software-factory) (MIT).
