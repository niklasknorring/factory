import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONTRACT_FILE, parseContract } from "../core/contract.ts";
import { BUNDLED_SKILLS } from "../core/skills.ts";
import { devCommandFrom, type Facts } from "./detect.ts";

const TEMPLATES = join(import.meta.dirname, "templates");
const FACTORY_SKILLS = join(import.meta.dirname, "../../.agents/skills");
/** Used when the repo has no gate yet; the first backlog issue creates it. */
export const DEFAULT_GATE = "npm run gate";

const GIT_ALLOW = ["add", "commit", "stash", "restore", "mv", "rm", "status", "diff", "log", "show"].map((c) => `Bash(git ${c}*)`);

/** Claude-syntax allow list for headless runs. Starts narrow; the run page's "Allow in future runs" widens it. */
export function allowedTools(f: Facts): string[] {
  const pm = f.packageManager ?? "npm";
  const stackTools: Record<Facts["stack"], string[]> = {
    node: [`Bash(${pm} run *)`, `Bash(${pm} test*)`, "Bash(npx tsc *)", "Bash(npx vitest *)", "Bash(npx eslint *)", "Bash(node *)"],
    cargo: ["Bash(cargo *)"],
    go: ["Bash(go *)"],
    python: ["Bash(python -m *)", "Bash(pytest*)", "Bash(python *)"],
    make: ["Bash(make *)"],
    // Greenfield: the first issue picks the stack, so allow the usual runners.
    unknown: ["Bash(npm run *)", "Bash(npm test*)", "Bash(node *)", "Bash(python -m *)"],
  };
  // A repo with no gate yet is scaffolded by its first issue, which must install dependencies.
  const install = f.gate === null ? [`Bash(${pm ?? "npm"} install*)`, `Bash(${pm ?? "npm"} add*)`, "Bash(pip install*)"] : [];
  return [...new Set([...stackTools[f.stack], ...GIT_ALLOW, "Bash(mkdir *)", "Bash(ls*)", ...install])];
}

export const DISALLOWED_TOOLS = [
  "Bash(git push*)",
  "Bash(git reset --hard*)",
  "Bash(rm -rf *)",
  "Bash(git checkout -b *)",
  "Bash(git switch *)",
  "Bash(vercel *)",
  "Bash(swa *)",
  "Bash(func *)",
  "Bash(az *)",
  "Bash(aws *)",
  "Bash(gcloud *)",
  "Bash(kubectl *)",
  "Read(./**/.env)",
  "Read(./**/.env.*)",
];

/** The contract every onboarded target starts with: the vocabulary of the issue-tracker docs, one `issue` loop. */
export function buildContract(f: Facts): Record<string, unknown> {
  const agent = !f.agents.claude && f.agents.copilot ? "copilot" : "claude";
  const claude = agent === "claude";
  return {
    backlog: ".scratch/*/issues/*.md",
    status: {
      pattern: "^Status: ([a-z-]+)(?: \\((\\d{4}-\\d{2}-\\d{2})\\))?",
      pickable: ["ready-for-agent"],
      done: "done",
      escalated: ["needs-info", "needs-human"],
      human: ["ready-for-human", "needs-triage"],
      neverPick: ["needs-info", "needs-human", "ready-for-human", "wontfix", "needs-triage", "blocked"],
    },
    dependsOn: "^Depends on ([0-9, ]+)",
    independent: "\\bIndependent\\.",
    comments: "## Comments",
    acceptance: "## Acceptance",
    loops: {
      issue: {
        ...(claude ? {} : { agent }),
        command: "/issue-loop {path}",
        gate: f.gate ?? DEFAULT_GATE,
        timeoutSeconds: 3600,
        ...(claude ? { maxBudgetUsd: 6, model: "sonnet", permissionMode: "acceptEdits", settingSources: ["project", "local"] } : {}),
        allowedTools: claude ? allowedTools(f) : allowedTools(f).map(toCopilot),
        disallowedTools: claude ? DISALLOWED_TOOLS : DISALLOWED_TOOLS.map(toCopilot),
      },
    },
    crossLink: { blockedStatus: "blocked", blockedByLine: "Blocked by {path}" },
    branch: f.git.branch ?? "main",
    // The dashboard can start, stop and restart the project's own app.
    ...(devCommandFrom(f) ? { run: { command: devCommandFrom(f) } } : {}),
    // The dashboard can start and switch `feat/*` branches; each is pushed to a branch of the same name.
    workBranches: ["feat/*"],
    backlogCommitPrefix: "chore(backlog):",
    // Owners push from the dashboard (two clicks, gate first) only where there is a GitHub remote to push to.
    ...(f.signals.hasGithubRemote ? { push: { remote: "origin", gate: f.gate ?? DEFAULT_GATE } } : {}),
  };
}

/** `Bash(npm run *)` → `shell(npm run:*)`, `Read(./x)` → `read(./x)`: Copilot's pattern syntax. */
export function toCopilot(p: string): string {
  const m = /^(\w+)\((.*)\)$/.exec(p);
  if (!m) return p;
  if (m[1] === "Bash") return `shell(${m[2]!.replace(/\s*\*$/, "").replace(/\*$/, "")}:*)`;
  return `${m[1]!.toLowerCase()}(${m[2]})`;
}

export type InitResult = { written: string[]; skipped: string[]; errors: string[] };

/**
 * Write the mechanical part of onboarding: git repo, contract, issue-loop skill, tracker docs, the
 * bundled skills, log. Never overwrites: a file that exists is reported as skipped, so re-running
 * onboarding on a half-onboarded repo is safe.
 */
export function initTarget(f: Facts): InitResult {
  const out: InitResult = { written: [], skipped: [], errors: [] };
  if (f.git.insideRepoAt) {
    out.errors.push(`${f.path} is inside the git repo at ${f.git.insideRepoAt}; onboard that repo instead`);
    return out;
  }
  mkdirSync(f.path, { recursive: true });
  if (!f.git.isRepo) {
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: f.path });
    f.git.isRepo = true;
    f.git.branch = "main";
  }

  const put = (rel: string, text: string) => {
    const file = join(f.path, rel);
    if (existsSync(file)) return void out.skipped.push(rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    out.written.push(rel);
  };
  const tpl = (name: string) => readFileSync(join(TEMPLATES, name), "utf8");

  const contract = buildContract(f);
  const text = JSON.stringify(contract, null, 2) + "\n";
  const parsed = parseContract(text);
  if (!parsed.ok) {
    out.errors.push(...parsed.errors.map((e) => `generated contract invalid: ${e}`));
    return out;
  }
  put(CONTRACT_FILE, text);

  const gate = String((contract.loops as any).issue.gate);
  put(".claude/skills/issue-loop/SKILL.md", tpl("issue-loop.SKILL.md").replaceAll("{{gate}}", gate).replaceAll("{{testHint}}", testHint(f)));
  put(".claude/settings.json", JSON.stringify({ permissions: { allow: allowedTools(f), deny: DISALLOWED_TOOLS.filter((t) => t.startsWith("Read(")) } }, null, 2) + "\n");
  put("docs/agents/issue-tracker.md", tpl("issue-tracker.md"));
  put("docs/agents/triage-labels.md", tpl("triage-labels.md"));
  put(".scratch/issue-loop/log.md", tpl("log.md"));

  for (const skill of BUNDLED_SKILLS) {
    const dest = join(f.path, ".claude/skills", skill);
    if (existsSync(dest)) out.skipped.push(`.claude/skills/${skill}`);
    else {
      cpSync(join(FACTORY_SKILLS, skill), dest, { recursive: true });
      out.written.push(`.claude/skills/${skill}`);
    }
  }
  return out;
}

function testHint(f: Facts): string {
  const hints: Record<Facts["stack"], string> = {
    node: "Tests live next to the code (`*.test.*`) and run through the gate's test step.",
    cargo: "Unit tests sit in the module (`#[cfg(test)]`); integration tests in `tests/`.",
    go: "Tests sit next to the code as `*_test.go`.",
    python: "Tests live in `tests/` and run with pytest.",
    make: "Use the project's `make` targets for checks.",
    unknown: "The stack is chosen by the first issue; record the test layout in `CLAUDE.md`.",
  };
  return hints[f.stack];
}
