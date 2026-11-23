import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import {
  BUNDLED_SKILLS,
  isSkillDirName,
  LOOP_SKILL,
  parseSkillFrontmatter,
  parseSkillSource,
  SKILLS_DIR,
  sourceText,
  type SkillRef,
  type SkillSource,
} from "../core/skills.ts";
import { git } from "./git.ts";

const run = promisify(execFile);

/** A skill in a target, as the Skills tab and the chat picker show it. */
export type SkillView = {
  /** The folder name, which is also what the slash form uses. */
  dir: string;
  name: string;
  description: string;
  /** Relative to the target root, e.g. `.claude/skills/tdd`. */
  path: string;
  /** `loop`: what runs the issues. `bundled`: put there by onboarding. `added`: anything else. */
  origin: "loop" | "bundled" | "added";
};

const SKILL_ROOTS = [SKILLS_DIR, ".agents/skills"];

/** Skills the agents in this target can use: folders with a SKILL.md under `.claude/skills` or `.agents/skills`. */
export function listSkills(targetPath: string): SkillView[] {
  const seen = new Map<string, SkillView>();
  for (const root of SKILL_ROOTS) {
    let dirs: string[];
    try {
      dirs = readdirSync(join(targetPath, root), { withFileTypes: true }).filter((d) => d.isDirectory() || d.isSymbolicLink()).map((d) => d.name);
    } catch {
      continue;
    }
    for (const dir of dirs.sort()) {
      if (seen.has(dir)) continue;
      let text: string;
      try {
        text = readFileSync(join(targetPath, root, dir, "SKILL.md"), "utf8");
      } catch {
        continue;
      }
      const fm = parseSkillFrontmatter(text);
      seen.set(dir, {
        dir,
        name: fm.name ?? dir,
        description: fm.description ?? "",
        path: `${root}/${dir}`,
        origin: dir === LOOP_SKILL ? "loop" : BUNDLED_SKILLS.includes(dir) ? "bundled" : "added",
      });
    }
  }
  // Added ones first: they are what the owner went looking for.
  const rank = { added: 0, bundled: 1, loop: 2 };
  return [...seen.values()].sort((a, b) => rank[a.origin] - rank[b.origin] || a.dir.localeCompare(b.dir));
}

export const skillRefOf = (s: SkillView): SkillRef => ({ dir: s.dir, name: s.name, path: s.path });

const SCRIPT_EXT = /\.(sh|bash|zsh|mjs|cjs|js|ts|py|rb|pl|ps1)$/i;
export const MAX_SKILL_BYTES = 150 * 1024 * 1024;
const MAX_SKILL_FILES = 5000;
const MAX_ARCHIVE_BYTES = 300 * 1024 * 1024;
const STAGE_MINUTES = 20;

/** A skill found in a repo, before anything is installed. */
export type Candidate = {
  dir: string;
  name: string;
  description: string;
  files: number;
  bytes: number;
  /** Files that can execute (shell, JS, Python …), the first few. The agent may run them. */
  scripts: string[];
  /** Already in the target under this folder name. Installing it again replaces it. */
  installed: boolean;
  /** Why it can't be installed, when it can't. */
  problem?: string;
};

export type Inspected = { stage: string; source: string; candidates: Candidate[] };
export type Fail = { ok: false; error: string };
type Staged = { dispose: () => void; at: number; found: Map<string, { abs: string; candidate: Omit<Candidate, "installed"> }> };

/** Fetches a repo's archive and unpacks it into a fresh folder: the repo's top folder, and how to delete what was fetched. */
export type Download = (source: SkillSource) => Promise<{ root: string; dispose: () => void }>;

async function download(source: SkillSource): Promise<{ root: string; dispose: () => void }> {
  const dir = mkdtempSync(join(tmpdir(), "factory-skill-"));
  try {
    const url = `https://codeload.github.com/${source.owner}/${source.repo}/tar.gz/${source.ref ?? "HEAD"}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(120_000), redirect: "follow" });
    if (res.status === 404) throw new Error("GitHub has no such public repository, branch or tag. A private repository can't be fetched here.");
    if (!res.ok || !res.body) throw new Error(`GitHub answered ${res.status}`);
    if (Number(res.headers.get("content-length") ?? 0) > MAX_ARCHIVE_BYTES) throw new Error("That repository is too big to fetch here.");
    const archive = join(dir, "repo.tar.gz");
    let got = 0;
    const counted = Readable.fromWeb(res.body as never).on("data", (chunk: Buffer) => {
      got += chunk.length;
      if (got > MAX_ARCHIVE_BYTES) counted.destroy(new Error("That repository is too big to fetch here."));
    });
    await pipeline(counted, createWriteStream(archive));
    const out = join(dir, "tree");
    mkdirSync(out);
    // tar refuses absolute paths and `..` by default; links are skipped when files are read.
    await run("tar", ["-xzf", archive, "-C", out], { timeout: 120_000 });
    rmSync(archive, { force: true });
    const tops = readdirSync(out);
    const root = tops.length === 1 && lstatSync(join(out, tops[0]!)).isDirectory() ? join(out, tops[0]!) : out;
    return { root, dispose: () => rmSync(dir, { recursive: true, force: true }) };
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

/** Everything a skill folder holds, without following links; hidden `.git` is left out. */
function walk(root: string): { rel: string; bytes: number }[] {
  const files: { rel: string; bytes: number }[] = [];
  const visit = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === ".git" || e.isSymbolicLink()) continue;
      const abs = join(dir, e.name);
      if (e.isDirectory()) visit(abs);
      else if (e.isFile()) files.push({ rel: relative(root, abs), bytes: lstatSync(abs).size });
      if (files.length > MAX_SKILL_FILES) return;
    }
  };
  visit(root);
  return files;
}

/** Folders holding a SKILL.md, shallowest first, not looking inside one that is itself a skill. */
function findSkillDirs(root: string, maxDepth = 5): string[] {
  const found: string[] = [];
  const visit = (dir: string, depth: number) => {
    if (existsSync(join(dir, "SKILL.md")) && lstatSync(join(dir, "SKILL.md")).isFile()) {
      found.push(dir);
      return;
    }
    if (depth >= maxDepth) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name === ".git" || e.name === "node_modules") continue;
      visit(join(dir, e.name), depth + 1);
    }
  };
  visit(root, 0);
  return found.sort((a, b) => a.split(sep).length - b.split(sep).length || a.localeCompare(b));
}

export type InstallResult = { ok: true; commit: string; installed: string[] } | Fail;

/**
 * Installs skills from GitHub into a target's `.claude/skills`, without anyone touching a CLI. Two
 * steps: `inspect` fetches the repo and says what skills it holds (nothing is written to the
 * target), `install` copies the ones the owner picked and commits only those folders, so the tree
 * stays clean for the next run. The skill is the owner's choice: it is instructions and scripts that
 * agents will follow, so the page shows what a skill contains before it is installed.
 */
export class SkillInstaller {
  #staged = new Map<string, Staged>();

  constructor(private deps: { download?: Download } = {}) {}

  #sweep() {
    const cutoff = Date.now() - STAGE_MINUTES * 60_000;
    for (const [id, s] of this.#staged) {
      if (s.at > cutoff) continue;
      s.dispose();
      this.#staged.delete(id);
    }
  }

  async inspect(targetPath: string, input: string): Promise<{ ok: true; inspected: Inspected } | Fail> {
    this.#sweep();
    const parsed = parseSkillSource(input);
    if (!parsed.ok) return parsed;
    const { source } = parsed;
    let fetched: Awaited<ReturnType<Download>>;
    try {
      fetched = await (this.deps.download ?? download)(source);
    } catch (e) {
      return { ok: false, error: `Could not fetch ${sourceText(source)}: ${e instanceof Error ? e.message : String(e)}` };
    }
    const { root, dispose } = fetched;
    const base = source.subdir ? resolve(root, source.subdir) : root;
    if (base !== root && !base.startsWith(root + sep)) {
      dispose();
      return { ok: false, error: "That folder is outside the repository." };
    }
    if (!existsSync(base)) {
      dispose();
      return { ok: false, error: `${sourceText(source)} has no folder ${source.subdir}.` };
    }

    const found: Staged["found"] = new Map();
    for (const abs of findSkillDirs(base)) {
      // A skill at the very top is named after the repo or folder it came from.
      const dir = abs === root ? source.repo : basename(abs);
      if (!isSkillDirName(dir) || found.has(dir)) continue;
      const fm = parseSkillFrontmatter(readFileSync(join(abs, "SKILL.md"), "utf8"));
      const files = walk(abs);
      const bytes = files.reduce((n, f) => n + f.bytes, 0);
      const scripts = files.filter((f) => SCRIPT_EXT.test(f.rel)).map((f) => f.rel);
      found.set(dir, {
        abs,
        candidate: {
          dir,
          name: fm.name ?? dir,
          description: fm.description ?? "",
          files: files.length,
          bytes,
          scripts: scripts.slice(0, 6),
          ...(files.length > MAX_SKILL_FILES
            ? { problem: `It has more than ${MAX_SKILL_FILES} files.` }
            : bytes > MAX_SKILL_BYTES
              ? { problem: `It is over ${MAX_SKILL_BYTES / 1024 / 1024} MB.` }
              : {}),
        },
      });
    }
    if (!found.size) {
      dispose();
      return { ok: false, error: `Found no skill in ${sourceText(source)}. A skill is a folder with a SKILL.md file.` };
    }
    const stage = randomUUID();
    this.#staged.set(stage, { dispose, at: Date.now(), found });
    return { ok: true, inspected: { stage, source: sourceText(source), candidates: this.#candidates(targetPath, found) } };
  }

  #candidates(targetPath: string, found: Staged["found"]): Candidate[] {
    return [...found.values()].map(({ candidate }) => ({ ...candidate, installed: existsSync(join(targetPath, SKILLS_DIR, candidate.dir)) }));
  }

  /** Copy the picked skills into the target and commit only them. Nothing is left behind if it fails. */
  async install(targetPath: string, stage: string, dirs: string[], replace: boolean): Promise<InstallResult> {
    this.#sweep();
    const staged = this.#staged.get(stage);
    if (!staged) return { ok: false, error: "That lookup has expired. Look the link up again." };
    if (!dirs.length) return { ok: false, error: "Pick at least one skill." };
    const picked = dirs.map((d) => ({ dir: d, entry: staged.found.get(d) }));
    const missing = picked.find((p) => !p.entry);
    if (missing) return { ok: false, error: `"${missing.dir}" is not one of the skills that were found.` };
    const problem = picked.find((p) => p.entry!.candidate.problem);
    if (problem) return { ok: false, error: `${problem.dir} can't be installed: ${problem.entry!.candidate.problem}` };

    const paths = dirs.map((d) => `${SKILLS_DIR}/${d}`);
    const replacing = dirs.filter((d) => existsSync(join(targetPath, SKILLS_DIR, d)));
    if (replacing.length && !replace) return { ok: false, error: `${replacing.join(", ")} ${replacing.length === 1 ? "is" : "are"} already installed. Tick "Replace" to overwrite.` };
    const status = await git(targetPath, ["status", "--porcelain", "--", ...paths]);
    if (!status.ok) return { ok: false, error: status.error };
    if (status.out.trim()) return { ok: false, error: `${paths.join(", ")} has uncommitted changes; commit or discard them first.` };

    mkdirSync(join(targetPath, SKILLS_DIR), { recursive: true });
    const undo = async () => {
      await git(targetPath, ["reset", "-q", "--", ...paths]);
      for (const d of dirs) rmSync(join(targetPath, SKILLS_DIR, d), { recursive: true, force: true });
      if (replacing.length) await git(targetPath, ["checkout", "--", ...replacing.map((d) => `${SKILLS_DIR}/${d}`)]);
    };
    try {
      for (const { dir, entry } of picked) {
        const dest = join(targetPath, SKILLS_DIR, dir);
        rmSync(dest, { recursive: true, force: true });
        cpSync(entry!.abs, dest, { recursive: true, filter: (src) => basename(src) !== ".git" && !lstatSync(src).isSymbolicLink() });
      }
    } catch (e) {
      await undo();
      return { ok: false, error: `Copying failed: ${e instanceof Error ? e.message : String(e)}` };
    }
    const add = await git(targetPath, ["add", "-A", "--", ...paths]);
    if (!add.ok) {
      await undo();
      return { ok: false, error: `Staging failed (is ${SKILLS_DIR} ignored by git?): ${add.error}` };
    }
    // Replacing a skill with identical files has nothing to commit; that is a success, not an error.
    const unchanged = await git(targetPath, ["diff", "--cached", "--quiet", "--", ...paths]);
    if (unchanged.ok) {
      const head = await git(targetPath, ["rev-parse", "--short", "HEAD"]);
      return { ok: true, commit: head.ok ? head.out.trim() : "", installed: dirs };
    }
    const names = dirs.join(", ");
    const commit = await git(targetPath, ["commit", "-q", "-m", `chore(factory): ${replacing.length ? "update" : "install"} skill${dirs.length > 1 ? "s" : ""} ${names}`, "--", ...paths]);
    if (!commit.ok) {
      await undo();
      return { ok: false, error: `Committing failed: ${commit.error}` };
    }
    const head = await git(targetPath, ["rev-parse", "--short", "HEAD"]);
    return { ok: true, commit: head.ok ? head.out.trim() : "", installed: dirs };
  }
}
