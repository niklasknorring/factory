# Factory

Local control panel for coding-agent issue loops. It reads a target repo's
markdown backlog, runs a coding agent headless on one issue at a time (Claude
Code or GitHub Copilot CLI), checks the result in code, and shows progress in
a web UI on `127.0.0.1`.

Status: scaffold. See `.scratch/factory-v1/PRD.md` for the plan.

```
npm install
cp factory.example.json factory.json   # set your target paths
npm run dev                            # open http://127.0.0.1:4701
```

## Onboarding a new project

From the dashboard, choose **New project** then **Onboard existing**. Enter the
absolute path to a clean local Git repository and optionally a target name and
priorities. An agent follows the bundled onboarding skill: it reads the project,
creates missing factory instructions and a backlog, may run its checks, and
commits onboarding changes on the current branch. The factory verifies the
result before registering it and displaying its board. It never pushes or
deploys. If onboarding fails or is stopped, the existing repository and any
changes made so far remain in place; inspect them before retrying.
If a Git permission denial leaves onboarding files uncommitted, the factory
resumes the agent once with a correction and checks the result again.

One-time, so `/onboard` works in any session:

```
npm run onboard -- install-skill      # links /onboard and /bootstrap into ~/.claude/skills
```

Then, for each project (a git repo with code, or an empty folder): add
its folder to your VS Code workspace next to the factory, open Claude Code and
run

```
/onboard                              # picks the one workspace folder that isn't onboarded
/onboard /path/to/project  a short note on what it is, if it is new
```

The skill needs nothing from other targets: it
creates the git repo, `factory.config.json`, the `issue-loop` skill, tracker
docs, `AGENTS.md`/`CLAUDE.md`, PRDs and backlog issues, commits them, adds the
target to `factory.json` and runs `npm run onboard -- verify`. It asks one
question at most: what an empty project is for. Restart the factory after
(it reads `factory.json` at start) and the board is populated.

Which issues come out `ready-for-agent` and which wait for you is the skill's
status policy. Code does the mechanical half (`src/onboard/`, also usable on
its own: `npm run onboard -- detect|init|register|verify <path>`).

## Starting a project from nothing

From the dashboard: **New project** in the left rail. Give it a name and say
what it is for, pick a starter (or let the agent choose) and press Create.
The factory then

1. creates the folder (next to the factory unless you set `projectsDir` in
   `factory.json`, or change the location in the form) and runs `git init`,
2. writes the starter code (`node-ts` or `web`; `src/onboard/templates/stacks/`),
   runs `npm install` and the starter's own `npm run gate`, and stops if it is red,
3. adds the target to `factory.json` and the live list, so it shows at once,
4. runs an agent on the `bootstrap` + `onboard` skills to write the contract,
   `AGENTS.md`, PRD and backlog, and commit them,
5. verifies the result with the factory's own checks before calling it done.

The same thing from any Claude Code session, after `npm run onboard -- install-skill`:

```
/bootstrap my-app  A small service that ...
```

The pieces also work alone: `npm run onboard -- stacks` and
`npm run onboard -- scaffold <path> --stack node-ts|web|none [--name n] [--description d] [--no-install]`.
Nothing is pushed or deployed; creating the GitHub repo is yours. Jobs live in
server memory: restart the factory mid-job and the project stays registered, but
finish it with `/onboard <path>`.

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
- Per loop, `agent` (optional): `"claude"` (default) or `"copilot"`. The
  loop's command and permission fields are in that agent's terms; see
  [Agents](#agents). `chatAgent` (optional, top level) picks the agent for
  the triage and intake chats; default: the `issue` loop's agent.
- Change the primary run loop's agent from the project's **Run agent** menu.
  The profile editor saves the choice to `factory.config.json` for the next run
  without a restart. Each agent has a separate `agentProfiles` entry; the first
  edit moves existing loop options into the current agent's profile, preserving
  them when switching back. Profiles are validated against their own agent
  before saving. Unsupported controls do not carry between agents: for example,
  Copilot has no Claude budget cap or setting sources. Chats follow the selected
  agent unless the contract explicitly sets `chatAgent`.
- Model and effort use agent-specific dropdowns. Claude's models are aliases
  such as `sonnet` and `opus`; Copilot shows model IDs documented by its CLI
  and lets you enter another exact ID from Copilot's `/model` command. Model
  availability depends on your account and plan. See [Claude model aliases](https://code.claude.com/docs/en/model-config#model-aliases)
  and [Copilot CLI model selection](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference#choosing-a-model).
- Tool permissions can be copied from **Code and test (recommended)** or
  **CLI defaults**. The coding preset allows file edits, common npm checks,
  and local Git changes while denying push, branch changes, and destructive
  Git commands. Choosing a preset replaces both tool lists; existing profiles
  are not changed until saved. Expand **Advanced** to edit individual rules.
  Copilot's CLI defaults may deny edits and commands in headless runs. If a
  denied write prevents it from recording an escalation, the factory records
  its blocker on the issue instead of retrying with unchanged permissions.
- `status.format` (optional, `{ plain, dated }`) is how the factory writes a
  status line when it escalates or triages; defaults `Status: {status}` and
  `Status: {status} ({date})`. It must read back with `status.pattern`.
- Per loop: `timeoutSeconds` caps the whole run (it is then stopped and
  cleaned up like a manual stop); `stallSeconds` (default 600) is how long
  the agent may be silent before the run page warns; `maxBudgetUsd` is passed
  to `--max-budget-usd`.
- Per loop, for headless permissions (Claude; Copilot's are under
  [Agents](#agents)): `permissionMode` (`--permission-mode`;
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

## Agents

Each loop runs on one agent. The factory only knows each agent's CLI (flags,
output, permission syntax, usage unit); verification, gates, drains and
triage are the same for all of them.

| | Claude Code (`claude`) | GitHub Copilot CLI (`copilot`) |
|---|---|---|
| Started as | `claude -p … --output-format stream-json --verbose --session-id <uuid>` | `copilot -p … --output-format json --session-id <uuid> --no-ask-user --no-auto-update --no-remote` |
| Correction / next chat turn | `--resume <uuid>` | the same `--session-id <uuid>` |
| `allowedTools` / `disallowedTools` | `--allowedTools` / `--disallowedTools`, e.g. `Bash(npm run *)` | `--allow-tool=` / `--deny-tool=`, e.g. `shell(npm run)`, `shell(git:*)`, `write`, `url(docs.example.com)` |
| `model`, `effort` | `--model`, `--effort` (low…max) | `--model`, `--effort` (none…max) |
| Claude only | `maxBudgetUsd`, `permissionMode`, `settingSources` | refused in a Copilot loop |
| Usage | API-equivalent dollars | premium requests |
| Stop hook phase | yes | no: repo hooks did not run in `-p` mode (1.0.61) |
| Chats read-only by | `--disallowedTools Edit Write …`, `--strict-mcp-config` | `--deny-tool=write`, `--excluded-tools=create/edit`, read-only `shell(…)` allows, `--disable-builtin-mcps` |
| Instructions | `CLAUDE.md`, `.claude/skills/` | `AGENTS.md`, `.github/skills/` and `.claude/skills/` |

A slash command such as `/issue-loop {path}` invokes the skill of that name
in both. Each agent uses your own login; no API key. The factory never passes
an allow-everything flag (`bypassPermissions`, `--allow-all-tools`, `--yolo`).

Where each agent's program is, in `factory.json` (optional; default `claude`
and `copilot` on PATH):

```json
{ "agents": { "copilot": { "command": ["/usr/local/bin/copilot"] } } }
```

Preflight refuses a run whose agent program isn't there.

### Agent limits

The rail shows each agent's provider quota and what the factory's own runs
used inside each window (`GET /api/agents/limits`):

- **Claude Code**: the 5-hour session and the 7-day week, as `/usage` shows
  them. Claude prints a `rate_limit_event` in every run and chat turn; the
  factory keeps the newest one, and at start-up reads it back from the newest
  raw run logs. So the reading is as fresh as the last Claude process; the
  rail says how old it is. API-key logins send no windows and show none.
- **GitHub Copilot CLI**: premium requests for the month, from
  `gh api /copilot_internal/user` (the endpoint GitHub's own clients use; not
  a documented API). Needs `gh` installed and logged in; asked at most once a
  minute.
- Pace compares the share used with the share of the window gone and projects
  usage at reset: above 100 % means the limit comes before the reset.

An adapter's `limits` says where its quota comes from: `stream` (its own
`limits` events) or `command` (a command the driver runs and the adapter
parses).

## Running agents

"Run" on a ready issue starts the loop's agent on `"<loop command>"` in the
target repo (see [Agents](#agents) for the exact flags). The target's own
skills, instructions, settings and hooks load, and so do your user-level ones.

- Run history: `dataDir/factory.sqlite`; the raw stream of each run:
  `dataDir/runs/<run id>.jsonl`.
- After the agent's final result, the run stays in a "Stop hook" phase until
  the process exits, so a slow Stop hook in the target is visible as such.
- Tool calls that headless mode refused are listed on the run page, split
  into the commands Claude Code checks one by one, each with a suggested
  pattern. "Allow in future runs" adds it to the active agent profile's
  `allowedTools` (or the loop's legacy `allowedTools`) in the target's
  `factory.config.json` and commits only that file.
- Usage is shown in the agent's unit: Claude Code's API-equivalent dollars
  (on a Claude plan it counts toward usage limits rather than being billed),
  or Copilot's premium requests. Units are never added together.
- `FACTORY_CLAUDE='["node","test/fixtures/fake-claude.mjs"]'` (or
  `FACTORY_COPILOT=…`) swaps that agent for a fake that replays
  `FAKE_TRANSCRIPT` (see the script's header; Copilot transcripts are
  `test/fixtures/streams/copilot-*.jsonl`).

## Running issues one after another

"Run one after another" on the Board drains the ready issues of one feature
folder (an epic), or of the whole backlog, without you starting each run.

- Before each issue the backlog is re-read from disk, so an issue that just
  went `done` unblocks the next. Order is the normal pick order.
- It stops when nothing in scope can run, or as soon as a run ends anything
  but done: failed, stopped, timed out, or a preflight refusal (e.g. a dirty
  tree). An escalation stops it too, unless you untick "Stop when an issue
  escalates"; then it moves on to issues that don't depend on that one.
- Optional limits: issues, minutes, and spending in the issue loop's unit
  (dollars for Claude, premium requests for Copilot). They are checked between
  issues; a running issue is never cut short by them (its own `timeoutSeconds`
  and `maxBudgetUsd` still apply).
- "Pause after this issue" lets the current run finish, then stops. "Stop run"
  on the run page stops it now, which ends the drain as well.
- Single runs, triage writes and pushes are refused while a drain is on.
- API: `POST /api/targets/:name/drain` with `{ feature, maxIssues, maxCostUsd,
  maxPremiumRequests, maxMinutes, stopOnEscalation }` (all optional), `POST …/drain/pause`; the
  current or last drain is `drain` on `GET /api/targets`.
- A drain lives in the server's memory: restarting the factory ends it (the
  open run is closed as interrupted, as always).

## Chat with a project

Open **Chat** on a project to ask about its repository, documentation or
local Git history. This conversation is separate from issue chats and uses the
contract's `chatAgent`. Its transcript and agent session persist across server
restarts. The agent uses the same read-only chat permissions described below;
there is no issue proposal or Apply action in this conversation.

## Triage on the issue page

- **Triage** sets an issue's status and/or adds a dated note, committed as one
  backlog commit touching only that file.
- **Talk it through** is a chat with an agent (the contract's `chatAgent`)
  about the issue. Each message is one headless turn in the target; the first
  starts a session, later ones resume it, so each issue keeps one
  conversation, across server restarts too. If `chatAgent` changes, the next
  turn starts a new session. Transcripts live in `dataDir/factory.sqlite`.
- The chat agent can only read: its write tools are denied, other writes are
  refused headless and built-in MCP servers are off (see [Agents](#agents)).
  If files change anyway, the reply says which. Pasted screenshots are named
  in the prompt and, for Copilot, attached with `--attachment`.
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

### Filing in several targets from one prompt

The rail's **Organize** control creates collapsible display groups and assigns
targets to them. Targets can remain ungrouped; removing a group only ungroups
its targets. Display groups are stored in `dataDir/rail-groups.json`, persist
across restarts, and do not grant cross-target issue filing.

Targets that belong together (tree-cms renders into family-tree, say) can be
grouped in `factory.json`:

```json
"groups": [{ "name": "tree", "targets": ["family-tree", "tree-cms"] }]
```

A group has two or more targets, any number of groups is fine, and a target
may be in several. An intake draft in one member can then file in every other
member:

- The agent may read the grouped targets (read-only, like its own) and ends
  with one `factory-intake` block: `feature` / `newIssues` for this target,
  plus `also: [{ "target": "tree-cms", "feature": "...", "newIssues": [...] }]`
  for the others. Leave `feature` / `newIssues` out when everything belongs
  elsewhere. Each part is checked against *that* target's contract (statuses,
  backlog glob, numbering).
- The proposal shows one section per target, each with its own folder field.
  **Create** makes one backlog commit per target, only the new files. If a
  later commit fails the earlier ones are taken back, so it lands everywhere
  or nowhere. **Create and run** starts the loop on the first target (this
  one first) that has an issue which can run. Every target must be idle.
- An issue that can't start before an issue elsewhere is done says so with
  `"blockedBy": [{ "target": "tree-cms", "slug": "export-ids" }]` (only
  issues filed in the same proposal). The factory writes the waiting target's
  own convention, from its contract:

  ```json
  "crossLink": { "blockedStatus": "blocked", "blockedByLine": "Blocked by {path}" }
  ```

  `blockedStatus` must be in `status.neverPick`; `{path}` is the blocker's
  path relative to the waiting target's root (`../tree-cms/.scratch/...`). A
  target without `crossLink` has no such convention, so a `blockedBy` on its
  issues is refused rather than invented. Inside one target use `Depends on`.
- What is pluggable: the group (config, no code), each target's wording
  (`crossLink`, `backlog`, `status` in its contract), and the agent (each
  target's `chatAgent`). Nothing in the factory names a target.

### Looking at your other projects while designing

An agent in one target can't see the others, so "how does padelclub deploy?"
had no answer. Two ways to give it one:

- **The digest (every target, automatic).** Before each run and chat turn the
  factory rebuilds `data/portfolio/`: an `index.md` and one page per target
  with its gate command, backlog features, top-level files, its own agent
  instructions (`CLAUDE.md`, else `AGENTS.md`, cut at 8000 characters) and its
  `.github/workflows/*.yml` (each cut at 5000). Where deploy, hosting and
  convention precedents live. Claude chats and runs may read it, and are told
  so (runs through `--append-system-prompt`, chats in the first prompt). It is
  closed to edits in runs (`Edit(//…)` deny rule), regenerated every time, and
  holds only what each repo's own files say; the factory names no target.
  Copilot runs have no flag to be told about it, so only Copilot *chats* see it.
- **Groups (deep dives, intake only).** For the raw code of a few repos that
  belong together, put them in a group (see above); an intake chat in one
  member can read the others. Use it for projects on the same host, say
  `{ "name": "hetzner", "targets": ["phonebot", "padelclub", "2ndbrain"] }`.

## Running the project's app

A target can let the factory start its own app, usually a dev server, from the
**Run app** tab:

```json
"run": { "command": "npm run dev" }
```

Optional fields: `cwd` (relative to the repo, default `.`), `env` (added to the
app's environment), `port` (passed to the app as `PORT`, and the only port the
factory looks for), `url` (the link to show instead of the one found; must be
`localhost`, `127.0.0.1` or `[::1]`), `readyTimeoutSeconds` (default 60).

- **Start, Stop, Restart** and a state: Not running, Starting, Running,
  Stopping, Crashed (it exited with an error while running), Didn't start (it
  exited, or opened no port within `readyTimeoutSeconds`). The target's rail
  entry and the tab carry a lamp for it.
- **The link.** Dev servers pick their own port (Vite and Next move on when
  one is taken), so the factory finds it instead of assuming one: it lists
  what the app's process tree is listening on (`ps` and `lsof`, macOS and Linux),
  and falls back to the address the app printed, if that answers. A pinned
  `port` or `url` is checked by connecting to it, which also suits a command
  that starts something else (`docker compose up`). The link shows once a port
  is open.
- **Output.** The tab shows the last 2000 lines of what the app printed.
- **No command yet?** The tab suggests the project's own `dev` (else `start`,
  else `serve`) script, and saving it writes `run` to `factory.config.json` and
  commits that file alone. Onboarding writes it for new targets.
- **Environment.** The app gets the factory's environment minus `FACTORY_*`,
  `npm_*`, `INIT_CWD`, `NODE_ENV` and `PORT`, so a leaked `NODE_ENV` can't change
  what a dev server does. Then `env`, then `PORT` from `port`.
- **Lifetime.** The app runs in its own process group, so Stop ends its
  children too (SIGTERM, then SIGKILL after 5 s). Apps end with the factory: on
  Ctrl-C or SIGTERM they are stopped first. Restarting the factory (including
  `npm run dev` reloading on a source change) therefore stops them.
- An agent run building in the same repo can clash with a running dev server
  (Next.js's `.next` folder is shared); the tab warns, it does not block.
- API: `GET /api/targets/:name/app` (state, the contract's settings, a suggested
  command), `POST …/app/start`, `…/app/stop`, `…/app/restart`,
  `GET …/app/logs?after=<n>`, `PUT …/app/config` with `{ command }`. `app` on
  `GET /api/targets` carries `{ state, url }`. State changes arrive as
  `app-changed` events on `/api/events`, new output as `app-log`.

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

### Work branches (pull requests and previews)

To get a pull request instead of pushing to the integration branch, let the
contract allow work branches:

```json
"branch": "main",
"workBranches": ["feat/*"],
"push": { "remote": "origin", "gate": "npm run gate" }
```

`branch` stays the integration branch. With `workBranches` the target's header
shows a **Branch** switcher: pick an allowed local branch, or **New branch…** to
create one from `branch` (for example `feat/mylly-suite`). It needs a clean
tree and an idle target, and the backlog on screen is the one on that branch.
Runs and pushes then apply to whatever allowed branch is checked out; any other
branch is refused as before. **Push** sends the branch to the remote branch of
the same name and lists only the commits since the integration branch. For a
GitHub remote the Push tab links to the pull request page
(`compare/<branch>...`), which is also where hosts like Azure Static Web Apps
build a preview. Patterns are a name prefix plus `*` (`feat/*`, `release/v*`).
Agents still can't create branches: that stays in `disallowedTools`.

Pushes are never forced. Runs and backlog writes wait while a push runs.
Git uses your own credentials and never prompts (`GIT_TERMINAL_PROMPT=0`),
so a missing login fails with git's message. Agents still can't push: that
stays in each target's `disallowedTools`.

Some designs (envelope + gates, SQLite trace, in-session correction) are
derived from [Super Simple Software Factory](https://github.com/disler/super-simple-software-factory) (MIT).
