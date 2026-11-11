---
name: onboard
description: Onboard a repo — existing or brand new and empty — as a factory target with almost no human input. Writes the contract, issue-loop skill, instructions, PRDs and backlog issues, commits them, registers the target in factory.json and verifies the dashboard can run it. Use when asked to onboard, add, plug in or set up a project/repo/target for the factory, or pass `/onboard <path> [what it is]`.
---

# Onboard a project to the factory

Goal: after this skill, the target shows on the factory dashboard with a
populated backlog and at least one issue the factory can run, and the human
did nothing but type `/onboard <path>`. Nothing may be copied from another
target: everything needed ships with the factory (`src/onboard/`), so this
works on an empty disk.

Arguments, all optional: `[path] [brief]`. `path` is the target repo (it may be
empty or not exist yet). `brief` is free text on what the project is or should
become.

## 0. Find the factory and the target

This skill is usually run from a VS Code workspace (or a `claude --add-dir`
session) holding the factory and the project as separate folders, and the
session may have started in either. So never assume the working directory.

- **Factory root** (`FACTORY` below): the real path three levels above this
  skill's directory (`<base dir>/../../..`; resolve symlinks with `realpath`:
  the skill is normally reached through a link in `~/.claude/skills`).
  Run every command as `npm --prefix "$FACTORY" run -s onboard -- <cmd> …`, and
  always pass **absolute** paths.
- **Target**: the `path` argument if there is one. Otherwise take the session's
  working directories (primary plus additional) and run
  `npm --prefix "$FACTORY" run -s onboard -- candidates <dir>…`. It drops the
  factory itself, folders that don't exist, packages inside another repo and
  targets already in `factory.json`.
  - Exactly one left: that is the target.
  - Several: ask once which (multi-select; onboard each chosen one in turn).
  - None, and `path` was not given: say what was dropped and why, and stop.
- A folder that can't be edited from this session isn't in its working
  directories. Tell the user to add it to the workspace (or `claude --add-dir`)
  and stop. Don't work around it.

**Human interaction budget: zero questions, one exception.** If the target is
empty and no brief was given, ask once what it is for, in one or two sentences.
Everything else you decide, record as an assumption in the PRD, and move on.
The user reviews the result afterwards (§8); that is cheaper than interviewing.

## Hard rules

- **Never overwrite or restructure a file that exists.** Add to it or skip it.
- **No cloud side effects.** Don't call paid or remote APIs, deploy, upload, or
  run the target's deploy/seed/sync scripts. Never read `.env*` or other
  secrets. Never push.
- **Source material is not yours to invent.** Facts in `AGENTS.md`, PRDs and
  issues come from the repo, the brief or a command you ran. Where you had to
  guess, say "Assumption:" in the text so the owner can find it.
- **Touch only the target and `factory.json`.** Don't edit other targets, don't
  put targets in a `groups` entry (mention a likely group in the report).
- Commands below are written `onboard <cmd> <path>`: short for
  `npm --prefix "$FACTORY" run -s onboard -- <cmd> <path>`.

## 1. Look

```
onboard detect <path>
```

It prints JSON: stack, package manager, scripts, the `gate` it could infer (or
null), git state, which files exist (`existing`), clues for the backlog
(`signals`), and which agent CLIs are installed. Read it before anything else.

- `git.dirty` non-empty: those files are the owner's work. Never stage them.
  Say so in the report (a dirty tree makes the factory refuse every run).
- `existing.contract` true: the target is already onboarded. Don't re-init;
  jump to §5 and only add what's missing (register, verify, new backlog).

## 2. Scaffold

```
onboard init <path>
```

Creates, only where absent: the git repo (branch `main`), `factory.config.json`,
`.claude/skills/issue-loop/` (the procedure and the `factory-result` block the
factory verifies), `.claude/settings.json`, `docs/agents/issue-tracker.md`,
`docs/agents/triage-labels.md`, `.scratch/issue-loop/log.md` and the bundled
skills (`tdd`, `to-issues`, `triage`, `diagnose`, `grill-me`). The output lists
`written` and `skipped`; keep `written`, you will commit it.

If `gate` was null the contract uses `npm run gate` and §6 makes the first
issue create it.

## 3. Understand the project

Existing code: read `README`, the manifest (`package.json`, `Cargo.toml`, …),
the top-level layout, `docs/`, and the files named in `signals`. Search for
`TODO|FIXME` (count, and sample the most telling). If `signals.hasGithubRemote`
and `gh` is installed and logged in, `gh issue list --limit 30 --json
number,title,body` (read-only; skip silently on any error).

Run the gate once if there is one: `timeout 600 <gate>`. Record green or red,
and for red the first failing cause. That is the baseline.

Empty target: the brief is all there is. Decide a conventional stack that fits
it, preferring what the owner's other tooling already assumes (`detect.agents`,
a global `~/.claude` hint, or Node/TypeScript when nothing speaks). Record it
as an assumption in `docs/adr/0001-stack.md` (context, decision, consequences).

## 4. Instructions for the agents

Write `AGENTS.md` as the single source and `CLAUDE.md` as the one line
`@AGENTS.md` (Copilot reads `AGENTS.md`, Claude Code `CLAUDE.md`). If either
exists, leave it and append a short `## Factory` section instead. Keep it under
60 lines, and only verified facts:

- What this is (two or three lines).
- Commands that you ran or read from the manifest, and the gate.
- Rules: work on the contract's branch, or a `feat/*` work branch the dashboard
  creates (`workBranches`); agents never create branches or push; no cloud side
  effects; logic in small tested modules; anything project-specific that the
  repo already states (conventions, languages, forbidden actions).
- Layout (a few lines).
- Agent skills: issue tracker is local markdown (`docs/agents/issue-tracker.md`),
  triage labels (`docs/agents/triage-labels.md`).

If the project has domain words an outsider would trip over, add a short
`CONTEXT.md` glossary. Skip it otherwise.

## 5. Backlog: PRDs and issues

Layout: `.scratch/<feature>/PRD.md` and `.scratch/<feature>/issues/NN-slug.md`,
numbered from `01` per feature. Follow `to-issues` for slicing (thin vertical
slices, each verifiable on its own) but **skip its quiz step**: nobody is there
to answer.

Which features:

1. **`setup`** — only what the baseline says is missing. Gate absent or red,
   no tests at all, no way to run the project. This is also the safety net: if
   nothing else qualifies as ready, `setup` must contain one issue that does
   (e.g. "make the gate exist and pass with one real test").
2. **One feature per theme** the brief, the TODOs, the GitHub issues or the
   README roadmap name. At most three features and about twelve issues in
   total for the first pass; the backlog grows from the dashboard after that.
   Greenfield: issue `01` scaffolds the stack and the gate; every other slice
   `Depends on 01`.

PRD (short): Problem, Goals, Non-goals, Decisions and assumptions, and the
issue list with one line each.

Issue file, exactly this shape (the factory parses the header, which is
everything before the first `## `):

```
# Title that names the behaviour

Status: ready-for-agent

Independent.            ← or: Depends on 01, 02.   (same feature folder)

## What

What to build, end to end. No file paths or code that will go stale.

## Acceptance

- Observable result an agent can check with a command or a test, offline.
```

**Status policy** — this is what decides what the dashboard offers to run:

- `ready-for-agent`: the acceptance is checkable by a command or test the agent
  can run offline, **and** no open decision is left. Issues from the brief, a
  TODO, or a GitHub issue with a clear outcome qualify. So do `setup` issues.
- `needs-triage`: inferred from reading the code alone (a guess about what the
  owner wants), or an open product choice. Put the question in `## What`.
- `ready-for-human`: needs a secret, an account, a deploy, a purchase, or a
  physical step. Never mark these `ready-for-agent`.
- Never `done` or `wontfix` on your own.

Acceptance must be falsifiable. "Works well" is not. If you can't write a check,
the issue is `needs-triage`.

## 6. Commit

Stage **only** what onboarding created or changed: the `written` list from
§2, plus the files you wrote. Never `git add -A` or `.`: the owner's dirty
files stay out. Commit on the current branch:

```
chore(factory): onboard to the factory
```

with the attribution line the session asks for. Greenfield: this is the first
commit, so everything is staged. No push.

## 7. Register and verify

```
onboard register <path>
onboard verify <path>
```

`verify` is the factory's own preflight plus checks that make a run succeed. It
exits non-zero with the failing check named. Fix the cause, commit, and run it
again; at most two rounds. A dirty tree because of the owner's files is the one
failure you leave and report instead.

## 8. Report

Short, for a human who skipped everything above:

- Target name, path, branch, gate, and the baseline (green/red).
- Backlog: issues per status, e.g. `7 ready-for-agent, 4 needs-triage, 1
  ready-for-human`, and which one runs first.
- **Assumptions to review**: the list, with where each is written.
- Anything left for the human (dirty files, a missing secret, a likely `groups`
  entry).
- How to see it: the factory reads `factory.json` at start, so restart it if it
  is already running (`npm run dev`, UI on http://127.0.0.1:4701), then open the
  target's board.

Don't paste the files back.
