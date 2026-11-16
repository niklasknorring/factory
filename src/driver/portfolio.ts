import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readBacklog } from "../core/backlog.ts";
import { loadContract } from "../core/contract.ts";
import { GUIDE_FILES, digestFile, referenceNote, renderIndex, renderTarget, type PortfolioTarget, type Reference } from "../core/portfolio.ts";
import type { Target } from "../server/config.ts";

const SKIP_TOP = new Set([".git", "node_modules", ".next", "dist", "build", ".venv", "__pycache__"]);

function read(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function names(dir: string): { name: string; dir: boolean }[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory() }));
  } catch {
    return [];
  }
}

/** What one target's own files say about it. Never throws: one unreadable repo must not hide the rest. */
export function describeTarget(t: Target): PortfolioTarget {
  const state = loadContract(t.path);
  let contractProblem: string | null = null;
  let gate: string | null = null;
  let features: PortfolioTarget["features"] = [];
  if (state.state === "valid") {
    gate = state.contract.loops.issue?.gate ?? null;
    const backlog = readBacklog(t.path, state.contract);
    if (backlog.ok) {
      const byFeature = new Map<string, { issues: number; done: number }>();
      for (const i of backlog.issues) {
        const f = byFeature.get(i.feature) ?? { issues: 0, done: 0 };
        f.issues++;
        if (i.status === state.contract.status.done) f.done++;
        byFeature.set(i.feature, f);
      }
      features = [...byFeature].map(([name, f]) => ({ name: name || "(root)", ...f }));
    } else contractProblem = backlog.errors[0] ?? "backlog unreadable";
  } else contractProblem = state.state === "missing" ? "no factory contract" : state.errors[0] ?? "contract invalid";

  let guide: PortfolioTarget["guide"] = null;
  for (const file of GUIDE_FILES) {
    const text = read(join(t.path, file));
    if (text !== null) {
      guide = { file, text };
      break;
    }
  }
  const top = names(t.path)
    .filter((e) => !SKIP_TOP.has(e.name))
    .map((e) => (e.dir ? `${e.name}/` : e.name))
    .sort();
  const workflows = names(join(t.path, ".github", "workflows"))
    .filter((e) => !e.dir && /\.ya?ml$/.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => {
      const text = read(join(t.path, ".github", "workflows", e.name));
      return text === null ? [] : [{ file: e.name, text }];
    });
  return { name: t.name, path: t.path, contractProblem, gate, features, guide, top, workflows };
}

/** Write through a temp file, so a reader never sees half a page and two writers can't interleave. */
function writeAtomic(file: string, text: string) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

/**
 * Rebuild the digest of `targets` in `dir` (which is the factory's own, so pages of targets that left the
 * config are removed). Cheap: a few small files per repo. Returns what to tell an agent about it.
 */
export function refreshPortfolio(targets: Target[], dir: string, now: () => Date = () => new Date()): Reference {
  mkdirSync(dir, { recursive: true });
  const described = targets.map(describeTarget);
  const keep = new Set(["index.md", ...described.map((d) => digestFile(d.name))]);
  for (const f of readdirSync(dir)) if (f.endsWith(".md") && !keep.has(f)) rmSync(join(dir, f), { force: true });
  for (const d of described) writeAtomic(join(dir, digestFile(d.name)), renderTarget(d));
  writeAtomic(join(dir, "index.md"), renderIndex(described, now().toISOString()));
  return { dir, note: referenceNote(dir) };
}
