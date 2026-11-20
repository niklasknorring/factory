---
name: bootstrap
description: Start a brand-new project from nothing as a factory target — create the folder, the git repo and working starter code, then onboard it with a contract, instructions, PRD and backlog. Use when asked to bootstrap, create, start or scaffold a new project, app, repo or service, or pass `/bootstrap <name or path> [what it is]`.
---

# Bootstrap a new project

Goal: from a name and a sentence, end with a folder that has a git repo, starter
code whose gate is green, and a populated factory backlog, registered on the
dashboard. `onboard` already does everything except the starter code, so this
skill adds that and then hands over to it.

Arguments, both optional: `[name or path] [brief]`. A path is absolute; a bare
name becomes a folder of that name next to the factory. `brief` is free text on
what the project is.

**Questions: one, only if there is no brief at all** ("what is it for, in a
sentence or two?"). Everything else you decide and record as an `Assumption:`.

## 0. Where things are

- **Factory root** (`FACTORY`): the real path three levels above this skill's
  directory (resolve symlinks with `realpath`). If your prompt names it, use that.
  Run commands as `npm --prefix "$FACTORY" run -s onboard -- <cmd> …`, with
  absolute paths. Below, `onboard <cmd>` is short for that.
- **Project path**: the argument, or `dirname "$FACTORY"/<name>`. If the prompt says
  the folder and its starter code already exist, skip §1 and §2.
- A folder that has content is not a bootstrap: say so and stop; `/onboard` is
  the skill for existing code.

## Hard rules

- Everything the starter needs ships with the factory (`src/onboard/templates/stacks/`).
  Never copy from another project, and never edit the factory's templates from here.
- No cloud side effects: no `gh repo create`, no remote, no push, no deploy, no
  account sign-ups. Package installs from the registry are fine. Say in the report
  that publishing the repo is the owner's step.
- Touch only the new project and, through `onboard register`, `factory.json`.

## 1. Choose the stack

```
onboard stacks
```

Pick from the brief, no questions:

- a screen people open in a browser → `web`
- a CLI, API, bot, worker or library → `node-ts`
- a stack the brief names that is not listed (Python, Rust, Next.js, …) or an
  unclear brief → `none`, and say why in `docs/adr/0001-stack.md` as an assumption;
  the `setup` feature's first issue then creates the stack and the gate.

## 2. Scaffold

```
onboard scaffold <path> --stack <id> --name <name> --description "<one line from the brief>"
```

It creates the folder, runs `git init` on `main`, writes the starter, installs
dependencies and runs the gate. Exit 0 means the gate is green. It prints JSON:
keep `written`. Non-zero: read the output, fix the cause inside the new project,
and run `onboard detect <path>` and the gate again; at most two rounds, then stop
and report. Never leave a red starter behind.

## 3. Onboard it

Read `$FACTORY/.agents/skills/onboard/SKILL.md` (or the copy in your prompt) and
follow it from §1 for this path and brief. What differs for a project that was
just scaffolded:

- Baseline: the gate exists and is green. Record it as "scaffold, green".
- §3: the stack decision is already made; write `docs/adr/0001-stack.md` from §1
  above (context: the brief; decision: the stack; consequences).
- §4: `README.md` exists. Add a `## What this is` section from the brief rather
  than replacing it. `AGENTS.md` lists the commands from the scaffold's scripts.
- §5: skip the `setup` feature when a gate and a test exist. The brief's themes
  become the features; issue `01` of the first feature is the thinnest working
  slice of the brief, built on the starter's placeholder (`greet`, `App`), which
  the issue replaces. With stack `none`, `setup` issue `01` scaffolds instead.
- §6: the first commit holds everything, scaffold included:
  `chore(factory): bootstrap project and onboard to the factory`.

## 4. Report

The onboard report (§8), plus: the path, the stack and why, and what is left for
the owner (a GitHub remote, a deploy). Don't paste files back.
