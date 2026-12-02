import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { CONTRACT_FILE } from "../core/contract.ts";

export type Stack = "node" | "cargo" | "go" | "python" | "make" | "unknown";

/** What onboarding can learn about a repo without asking anyone. */
export type Facts = {
  path: string;
  /** The directory exists. A missing one is created by `init`. */
  exists: boolean;
  /** Nothing in it but dotfiles (or nothing at all): a greenfield project. */
  empty: boolean;
  git: {
    isRepo: boolean;
    branch: string | null;
    commits: number;
    dirty: string[];
    /** Set when the path is inside another repo (a monorepo package): not onboardable as its own target. */
    insideRepoAt?: string;
  };
  stack: Stack;
  packageManager: "npm" | "pnpm" | "yarn" | "bun" | null;
  /** package.json scripts, when there is one. */
  scripts: Record<string, string>;
  /** The command the factory should run as the loop's gate; null when the repo has none yet. */
  gate: string | null;
  /** Why `gate` is what it is, for the PRD's baseline. */
  gateSource: "script" | "composed" | "ecosystem" | "none";
  existing: {
    contract: boolean;
    claudeMd: boolean;
    agentsMd: boolean;
    contextMd: boolean;
    readme: boolean;
    issueLoopSkill: boolean;
    /** `.scratch/<feature>` directories already there. */
    features: string[];
  };
  /** Clues for the backlog: where the repo says what is still to do. */
  signals: { todoFiles: string[]; docs: string[]; hasGithubRemote: boolean };
  /** Agent CLIs found on PATH. */
  agents: { claude: boolean; copilot: boolean };
};

export function detect(path: string): Facts {
  const exists = isDir(path);
  const entries = exists ? readdirSync(path) : [];
  const empty = entries.every((e) => e.startsWith("."));
  const has = (rel: string) => existsSync(join(path, rel));

  const scripts = readScripts(path);
  const stack = stackOf(path);
  const packageManager = stack === "node" ? pmOf(path) : null;
  const { gate, source } = gateOf(path, stack, scripts, packageManager);

  const scratch = join(path, ".scratch");
  const features = isDir(scratch) ? readdirSync(scratch).filter((f) => isDir(join(scratch, f)) && !f.startsWith(".")) : [];

  return {
    path,
    exists,
    empty,
    git: gitFacts(path),
    stack,
    packageManager,
    scripts,
    gate,
    gateSource: source,
    existing: {
      contract: has(CONTRACT_FILE),
      claudeMd: has("CLAUDE.md"),
      agentsMd: has("AGENTS.md"),
      contextMd: has("CONTEXT.md"),
      readme: entries.some((e) => /^readme(\.|$)/i.test(e)),
      issueLoopSkill: has(".claude/skills/issue-loop/SKILL.md") || has(".agents/skills/issue-loop/SKILL.md"),
      features,
    },
    signals: {
      todoFiles: entries.filter((e) => /^(todo|roadmap|backlog|plan|notes)(\.|$)/i.test(e)),
      docs: isDir(join(path, "docs")) ? readdirSync(join(path, "docs")).slice(0, 30).map((f) => `docs/${f}`) : [],
      hasGithubRemote: /github\.com/.test(run("git", ["remote", "-v"], path) ?? ""),
    },
    agents: { claude: onPath("claude"), copilot: onPath("copilot") },
  };
}

/** The command that starts the project's own app, from what the repo says about itself; null when it says nothing. */
export function devCommandFrom(f: Pick<Facts, "stack" | "scripts" | "packageManager">): string | null {
  if (f.stack !== "node") return null;
  const script = ["dev", "start", "serve"].find((s) => f.scripts[s]);
  return script ? `${f.packageManager ?? "npm"} run ${script}` : null;
}

/** Same, reading the repo: for a target that is already registered. */
export function devCommandOf(path: string): string | null {
  const stack = stackOf(path);
  return devCommandFrom({ stack, scripts: readScripts(path), packageManager: stack === "node" ? pmOf(path) : null });
}

function stackOf(path: string): Stack {
  const has = (f: string) => existsSync(join(path, f));
  if (has("package.json")) return "node";
  if (has("Cargo.toml")) return "cargo";
  if (has("go.mod")) return "go";
  if (has("pyproject.toml") || has("requirements.txt") || has("setup.py")) return "python";
  if (has("Makefile")) return "make";
  return "unknown";
}

function pmOf(path: string): Facts["packageManager"] {
  const has = (f: string) => existsSync(join(path, f));
  if (has("pnpm-lock.yaml")) return "pnpm";
  if (has("yarn.lock")) return "yarn";
  if (has("bun.lockb") || has("bun.lock")) return "bun";
  return "npm";
}

function readScripts(path: string): Record<string, string> {
  try {
    const pkg = JSON.parse(readFileSync(join(path, "package.json"), "utf8")) as { scripts?: Record<string, unknown> };
    return Object.fromEntries(Object.entries(pkg.scripts ?? {}).filter(([, v]) => typeof v === "string")) as Record<string, string>;
  } catch {
    return {};
  }
}

/**
 * The gate is one command that exits non-zero when the work is not good enough. Prefer the repo's
 * own `gate` script; else chain the checks it has; else the ecosystem's usual pair. null means
 * "none yet": the first backlog issue then creates it.
 */
function gateOf(
  path: string,
  stack: Stack,
  scripts: Record<string, string>,
  pm: Facts["packageManager"],
): { gate: string | null; source: Facts["gateSource"] } {
  if (stack === "node") {
    const run = (s: string) => (pm === "npm" ? `npm run ${s}` : `${pm} run ${s}`);
    if (scripts.gate) return { gate: run("gate"), source: "script" };
    const test = scripts.test && !/no test specified/.test(scripts.test) ? [pm === "npm" ? "npm test" : `${pm} test`] : [];
    const parts = [
      ...["lint", "typecheck"].filter((s) => scripts[s]).map(run),
      ...test,
      ...["build"].filter((s) => scripts[s]).map(run),
    ];
    return parts.length ? { gate: parts.join(" && "), source: "composed" } : { gate: null, source: "none" };
  }
  if (stack === "cargo") return { gate: "cargo clippy --all-targets -- -D warnings && cargo test", source: "ecosystem" };
  if (stack === "go") return { gate: "go vet ./... && go test ./...", source: "ecosystem" };
  if (stack === "make") {
    const targets = readTextOr(join(path, "Makefile"));
    for (const t of ["gate", "check", "test"]) if (new RegExp(`^${t}:`, "m").test(targets)) return { gate: `make ${t}`, source: "script" };
  }
  if (stack === "python" && (existsSync(join(path, "tests")) || existsSync(join(path, "test")))) {
    return { gate: "python -m pytest", source: "ecosystem" };
  }
  return { gate: null, source: "none" };
}

function gitFacts(path: string): Facts["git"] {
  if (!isDir(path) || run("git", ["rev-parse", "--is-inside-work-tree"], path) !== "true") {
    return { isRepo: false, branch: null, commits: 0, dirty: [] };
  }
  // The toplevel must be the target itself: a repo nested in someone else's repo is not onboarded.
  const top = run("git", ["rev-parse", "--show-toplevel"], path);
  if (top && !samePath(top, path)) return { isRepo: false, branch: null, commits: 0, dirty: [], insideRepoAt: top };
  const count = Number(run("git", ["rev-list", "--count", "HEAD"], path) ?? "0");
  return {
    isRepo: true,
    branch: run("git", ["symbolic-ref", "--short", "HEAD"], path),
    commits: Number.isFinite(count) ? count : 0,
    dirty: (run("git", ["status", "--porcelain"], path) ?? "").split("\n").filter(Boolean).map((l) => l.slice(3)),
  };
}

function samePath(a: string, b: string): boolean {
  return realpathSync(a) === realpathSync(b);
}

function run(cmd: string, args: string[], cwd: string): string | null {
  try {
    return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }).trim();
  } catch {
    return null;
  }
}

function onPath(cmd: string): boolean {
  return (process.env.PATH ?? "").split(":").some((d) => d !== "" && existsSync(join(d, cmd)));
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function readTextOr(p: string): string {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
}
