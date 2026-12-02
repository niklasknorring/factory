# AGENTS.md

## What this is

A local control panel and driver for coding-agent issue loops in other repos
("targets"). The product brief is `.scratch/factory-v1/PRD.md` — read it
before any non-trivial change.

## Rules

- **Conversation in English.**
- **Work on `main`.** No feature branches.
- **Localhost only.** The server starts agents that write to disk. It must
  never bind beyond loopback; `parseConfig` enforces this. Never deploy it.
- **No target knowledge in the factory.** Anything specific to a target repo
  (issue format, gate command, loop skill) comes from that target's contract
  file, never from code here.
- **Code disposes.** The agent's own report is a claim; the driver verifies
  it with gates before anything counts as done.
- **UI work**: load the `frontend-design` skill first and follow
  `docs/design.md` (tokens, lamp colours, copy rules).

## Commands

```
npm run dev        # server (tsx watch, :4700) + Vite UI (:4701, proxies /api)
npm start          # build UI, serve everything from :4700
npm test           # node:test via tsx, test/**/*.test.ts
npm run gate       # typecheck + test + build — must be green before commit
```

Local config: copy `factory.example.json` to `factory.json` (gitignored).

## Layout

- `src/agents/` — one adapter per coding agent CLI (`claude.ts`,
  `copilot.ts`): flags, output parsing, permission checks, usage unit. Nothing
  else in the factory may know an agent's flags or output format; add a new
  agent here and register it in `registry.ts`.
- `src/server/` — HTTP API (`app.ts`, testable via `app.request()`), entry
  (`main.ts`), factory config (`config.ts`). Driver modules land under
  `src/` as the PRD's modules get built.
- `src/onboard/` — the mechanical half of the `onboard` skill (detect a repo, write the
  contract and boilerplate, register, verify). CLI: `npm run onboard -- <cmd> <path>`.
  Templates in `src/onboard/templates/`. Generic: no target knowledge. `scaffold.ts` +
  `templates/stacks/<id>/` are the starter code for brand-new projects (`_gitignore` is
  written as `.gitignore`); every stack must ship a `gate` script that is green on arrival.
- `src/driver/bootstrap.ts` — the New project job (UI: `ui/src/NewProjectPage.tsx`): code
  scaffolds and proves the starter, an agent runs the `bootstrap` + `onboard` skills, code
  verifies. A skill that the agent must read is inlined into its prompt, since the new
  folder can't see the factory's `.agents/skills`.
- `src/driver/clone.ts` — onboard from a Git URL (`POST /api/onboard` with `url`): validates ssh/https URLs only,
  lists private keys in `~/.ssh` (header only, never contents), and builds the clone env (no prompts, `GIT_SSH_COMMAND`
  with `-i <key> -o IdentitiesOnly=yes` when one is picked). Keys are chosen by listed file name, never by path.
- `src/driver/skills.ts` — the Skills tab: lists a target's `.claude/skills`, and installs skills from a
  GitHub link (lookup, then install; copies the picked folders and commits only them). Chats can pick a
  skill per message (`skill` in the chat POST bodies; `src/core/skills.ts`).
- `src/driver/app-runner.ts` — the Run app tab: starts, stops and restarts a target's own app (its dev server) from
  the contract's `run` block, finds its port, keeps its output. Pure helpers in `src/core/app-run.ts`.
- `ui/` — Vite + React UI.
- `test/` — `*.test.ts`, `node:test` + `node:assert/strict`. Test through
  module interfaces with real-shaped input; no real model calls.

## Agent skills

### Issue tracker

Local markdown under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Canonical defaults (`needs-triage`, `needs-info`, `ready-for-agent`,
`ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.
