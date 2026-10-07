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
- An issue runs when its status is pickable and every dependency is `done`.
  Order: `Independent.` issues first, then the lowest number.

Some designs (envelope + gates, SQLite trace, in-session correction) are
derived from [Super Simple Software Factory](https://github.com/disler/super-simple-software-factory) (MIT).
