import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { detect } from "./detect.ts";

const STACKS_DIR = join(import.meta.dirname, "templates/stacks");

/** A starter the factory can write. Every one ships a `gate` script that is green on arrival. */
export type StarterStack = { id: string; label: string; description: string };

export const STACKS: readonly StarterStack[] = [
  { id: "node-ts", label: "TypeScript library or service", description: "Node 22, TypeScript, node:test. For a CLI, an API, a bot or a library." },
  { id: "web", label: "Web app", description: "Vite, React and TypeScript, with logic kept in plain tested modules." },
  { id: "none", label: "Empty repository", description: "Only the folder and git. The first backlog issue picks and creates the stack." },
];

export const stackIds = (): string[] => STACKS.map((s) => s.id);

/** Files named `_x` in a template are written as `.x`: npm strips `.gitignore` from packages. */
const unescape = (rel: string) => rel.split("/").map((s) => (s.startsWith("_") ? `.${s.slice(1)}` : s)).join("/");

export type ScaffoldOptions = {
  stack: string;
  /** The project's name: package name, README title. */
  name: string;
  /** One line on what it is; the README and package description. */
  description?: string;
};

export type ScaffoldResult = { ok: true; written: string[]; stack: string; gate: string | null } | { ok: false; error: string };

/** A package-safe name from anything a person types. */
export function packageName(name: string): string {
  const n = name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+|-+$/g, "");
  return n || "project";
}

/** One line, no quotes or backslashes: it lands inside a JSON string and a README. */
export function oneLine(text: string, max = 140): string {
  const line = (text.trim().split("\n")[0] ?? "").replace(/["\\]/g, "'").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/**
 * Create the project folder, `git init` it on `main`, and write the stack's starter files. Never
 * overwrites and never touches a folder with content in it: a project that already has code is
 * onboarded, not scaffolded. Writes files only; installing and running the gate is `checkScaffold`.
 */
export function scaffoldProject(path: string, o: ScaffoldOptions): ScaffoldResult {
  const stack = STACKS.find((s) => s.id === o.stack);
  if (!stack) return { ok: false, error: `unknown stack "${o.stack}"; choose one of ${stackIds().join(", ")}` };

  const facts = detect(path);
  const outer = facts.git.insideRepoAt ?? repoAround(path);
  if (outer) return { ok: false, error: `${path} is inside the git repo at ${outer}; pick a folder outside it` };
  if (facts.exists && !statSync(path).isDirectory()) return { ok: false, error: `${path} exists and is not a folder` };
  if (!facts.empty) return { ok: false, error: `${path} is not empty; onboard it instead of scaffolding it` };

  mkdirSync(path, { recursive: true });
  if (!facts.git.isRepo) execFileSync("git", ["init", "-q", "-b", "main"], { cwd: path });

  const written: string[] = [];
  if (stack.id !== "none") {
    const vars = { name: packageName(o.name), description: oneLine(o.description ?? "") || `${o.name}, started with the factory.` };
    const root = join(STACKS_DIR, stack.id);
    for (const file of walk(root)) {
      const rel = unescape(relative(root, file));
      const dest = join(path, rel);
      if (existsSync(dest)) continue;
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, fill(readFileSync(file, "utf8"), vars));
      written.push(rel);
    }
  }
  return { ok: true, written, stack: stack.id, gate: detect(path).gate };
}

/**
 * The git repo a new folder at `path` would land inside, or null. `detect` can't answer for a folder
 * that doesn't exist yet, so ask from the nearest ancestor that does. A repo at `path` itself is
 * not "around" it: that is an empty repo being reused.
 */
export function repoAround(path: string): string | null {
  let dir = dirname(path);
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  try {
    const top = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return top || null;
  } catch {
    return null;
  }
}

function fill(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (m, k: string) => vars[k] ?? m);
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))
    .sort();
}

export type StepResult = { ok: true } | { ok: false; step: string; output: string };

const run = (cmd: string, args: string[], cwd: string, timeoutMs: number): Promise<{ ok: boolean; output: string }> =>
  new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024, env: { ...process.env, CI: "1" } }, (err, stdout, stderr) => {
      const output = `${stdout}${stderr}`.trim().split("\n").slice(-30).join("\n");
      resolve({ ok: !err, output: output || err?.message || "" });
    });
  });

/**
 * Install dependencies and run the gate, so a fresh project is known to be green before anything
 * builds on it. A stack without a manifest has nothing to install and no gate: that passes. Network
 * use is the package registry only.
 */
export async function checkScaffold(path: string, o: { install?: boolean; timeoutMs?: number } = {}): Promise<StepResult> {
  const facts = detect(path);
  if (facts.stack !== "node" || facts.gate === null) return { ok: true };
  const timeoutMs = o.timeoutMs ?? 600_000;
  if (o.install !== false) {
    const i = await run("npm", ["install", "--no-audit", "--no-fund"], path, timeoutMs);
    if (!i.ok) return { ok: false, step: "npm install", output: i.output };
  }
  const g = await run("npm", ["run", "gate", "--silent"], path, timeoutMs);
  return g.ok ? { ok: true } : { ok: false, step: facts.gate, output: g.output };
}
